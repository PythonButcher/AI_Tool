"""Explicit production-build smoke, restart and recovery drill."""

from contextlib import closing, contextmanager
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

import pytest

from launch_readiness.build import PORTS
from launch_readiness.storage import transfer
from .support import Client, DATA, PUBLISHING, REPORTS, provision, release_report, save_model


STAGE = [sys.executable, "-m", "launch_readiness.staging", "--stop-on-eof"]


def test_configuration_required():
    result = subprocess.run(STAGE, capture_output=True, text=True, timeout=30, input="")
    assert result.returncode == 2 and "required: --data" in result.stderr
    print(f"Missing storage exited {result.returncode}: {result.stderr.splitlines()[-1]}")


@contextmanager
def stage(root):
    ports = json.loads(PORTS.read_bytes())
    hub, portal = (f"http://127.0.0.1:{ports[name]}" for name in ("hub", "portal"))
    log = root.parent / "startup.log"
    with log.open("w") as output:
        process = subprocess.Popen([*STAGE, "--data", root], stdin=subprocess.PIPE,
                                   stdout=output, stderr=subprocess.STDOUT)
        try:
            deadline = monotonic() + 90
            # Wait for this child to bind both ports before sending any credentials.
            while "Hub http://localhost:" not in log.read_text(errors="replace"):
                assert process.poll() is None and monotonic() < deadline, log.read_text(errors="replace")
                sleep(.1)
            with Client(hub) as public:
                for origin, path, name in ((hub, "/ready", "hub"), (portal, "/ready", "portal"),
                                           (hub, "/api/ready", "devstream"),
                                           (portal, PUBLISHING + "/ready", "publishing")):
                    public.url = origin
                    assert public.call("GET", path).json() == {"service": name}
                for origin in (hub, portal):
                    public.url = origin
                    page = public.call("GET", "/").text
                    script = re.search(r'<script[^>]+src="(/[^"]+\.js)"', page)
                    assert script and "javascript" in public.call("GET", script[1]).headers["Content-Type"]
                public.url = hub
                public.call("GET", DATA + "/datasets", 401)
            print(f"{hub} and {portal} HTML, JS, Hub/Devstream/Portal/Publishing readiness all 200")
            yield hub, portal
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise
        assert process.returncode == 0, log.read_text(errors="replace")


def approve_model(dev, dataset):
    selection = {"source": "devstream", "dataset_id": dataset, "title": "Sales", "scope_label": "All orders",
                 "as_of": "2026-11-30", "columns": [
                     {"field": "customers.region", "id": "region", "label": "Region", "type": "text"},
                     {"field": "orders.cents", "id": "value", "label": "Cents", "type": "integer"},
                 ]}
    path = PUBLISHING + "/selections"
    preview = dev.call("POST", path + "/preview", json={"selection": selection}).json()
    assert sorted(preview["manifest"]["rows"]) == [["East", 300], ["East", 1250], ["East", 1250], ["West", 875]]
    approval = dev.call("POST", path + "/approve", 201, json={
        "selection": selection, "reviewed_sha256": preview["reviewed_sha256"],
    }).json()
    return approval["approval_id"], preview["manifest"]


def test_boot_restart_and_offline_recovery(tmp_path):
    backup, restored = tmp_path / "backup", tmp_path / "restored"
    storage = [sys.executable, "-m", "launch_readiness.storage"]
    with TemporaryDirectory(dir=tmp_path) as folder:
        original = Path(folder)
        passwords = provision(original)
        with stage(original) as (hub, portal), Client(hub, passwords, "dev") as dev:
            assert dev.call("GET", DATA + "/datasets").json() == {"datasets": []}
            dataset = save_model(dev)
            rows = dev.reopen(dataset)["full_data"]
            fields = dev.call("GET", PUBLISHING + "/devstream-reports/datasets/" + dataset).json()
            assert fields["title"] == "Sales by region"
            approval, manifest = approve_model(dev, dataset)
            receipt, attachment = release_report(dev, "Reviewed sales", approval)
            with Client(hub, passwords, "admin") as admin:
                admin.call("GET", "/?app=admin")
                admin.call("GET", DATA + "/datasets")
                services = admin.call("GET", PUBLISHING + "/admin/monitoring").json()["services"]
                assert all(row["state"] == "healthy" for row in services), services
                admin.call("POST", PUBLISHING + "/admin/accounts/dev", json={"can_publish": False})
                dev.call("POST", REPORTS + "/review", 403)
            with pytest.raises(ValueError, match="in use"):
                transfer(original, backup, restore=False)
        with stage(original) as (hub, portal), Client(hub, passwords, "dev") as dev:
            assert dev.reopen(dataset)["full_data"] == rows
            print("Same-storage restart reopened four orders")
        subprocess.run([*storage, "backup", original, backup], check=True, timeout=60)

    assert not original.exists()
    start = monotonic()
    subprocess.run([*storage, "restore", backup, restored], check=True, timeout=60)
    copied = monotonic() - start
    with pytest.raises(ValueError, match="empty destination"):
        transfer(backup, restored, restore=True)
    with stage(restored) as (hub, portal), Client(hub, passwords, "dev") as dev:
        with Client(hub, passwords, "admin") as admin:
            dev.call("POST", REPORTS + "/review", 403)
            changes = admin.call("GET", PUBLISHING + "/admin/events?action=change_account").json()["events"]
            assert changes[0]["change"] == "can_publish=false"
            admin.call("POST", PUBLISHING + "/admin/accounts/dev", json={"can_publish": True})
        model = dev.reopen(dataset)
        assert model["dataset"]["kind"] == "model" and model["full_data"] == rows
        assert len(model["analysis_context"]["relationship_ids"]) == 1
        with closing(sqlite3.connect((restored / "approvals.db").as_uri() + "?mode=ro", uri=True)) as db:
            stored = db.execute("SELECT manifest FROM approved_tables WHERE id=?", (approval,)).fetchone()
            assert json.loads(stored[0]) == manifest
        stable = REPORTS + "/" + receipt["publication_id"]
        pinned = stable + "/versions/" + receipt["version_id"]
        with Client(hub, passwords, "user") as reader, Client(portal, passwords, "excluded") as excluded:
            reader.url = portal
            reader.call("GET", pinned.replace(REPORTS, "/publications"))
            for path in (stable, pinned):
                report = reader.call("GET", path).json()
                assert report["version_id"] == receipt["version_id"]
                assert report["snapshot"]["rows"] == manifest["rows"]
                assert reader.call("GET", path + "/assets/excel").content == attachment
                excluded.call("GET", path, 404)
                excluded.call("GET", path + "/assets/excel", 404)
        print(f"Restore {copied:.3f}s, through fresh startup and validation {monotonic() - start:.3f}s, "
              f"{len(attachment)} identical workbook bytes, ungranted reads 404")
