"""Drive the local launcher over HTTP with temporary backend code, storage and ports."""

from argparse import Namespace
from contextlib import ExitStack
import os
from pathlib import Path
import shutil
import socket
import sys
from time import monotonic, sleep

from backend import datastream_local as local
from backend.datastream_accounts import provision_test_accounts
from .support import Client, DATA, REPORTS, release_report


def free_ports(count):
    with ExitStack() as stack:
        sockets = [stack.enter_context(socket.socket()) for _ in range(count)]
        for sock in sockets:
            sock.bind(("127.0.0.1", 0))
        return [sock.getsockname()[1] for sock in sockets]


def test_launcher_http(tmp_path, monkeypatch):
    for key in list(os.environ):
        if key.startswith(("DATASTREAM_", "REACT_APP_", "VITE_", "FLASK_")):
            monkeypatch.delenv(key)
    for key in ("OPENAI_API_KEY", "GEMINI_API_KEY"):
        monkeypatch.setenv(key, "disabled")
    backend = tmp_path / "service"
    for package in ("backend", "publishing_portal/backend"):
        for directory, folders, files in os.walk(local.ROOT / package):
            folders[:] = [name for name in folders if name not in {"venv", ".venv", "storage", "__pycache__"}]
            out = backend / Path(directory).relative_to(local.ROOT)
            out.mkdir(parents=True, exist_ok=True)
            for name in files:
                if name.endswith(".py"):
                    shutil.copyfile(Path(directory) / name, out / name)
    settings = tmp_path / "test-accounts.json"
    passwords = provision_test_accounts(settings)
    ports = dict(zip(local.DEFAULT_PORTS, free_ports(len(local.DEFAULT_PORTS))))
    options = Namespace(skip_slipstream=True, slipstream=tmp_path, context_ledger=tmp_path,
                        **{f"{key}_port": value for key, value in ports.items()})
    portal = f"http://localhost:{ports['portal']}"
    ready = []

    def stop_when_verified(seconds):
        if not ready:
            sleep(seconds)
            return False
        url = ready[0]
        deadline = monotonic() + 120
        while not (local.signed_out(portal) and local.request_status(portal + "/")[0] == 200
                   and local.request_status(url + DATA + "/datasets")[0] == 200):
            assert monotonic() < deadline, "Local Portal or routed Devstream API did not start"
            sleep(.5)
        with (Client(url, passwords, "dev") as dev, Client(url, passwords, "user") as reader,
              Client(url, passwords, "admin") as admin):
            dev.call("GET", "/")
            dev.call("GET", "/?app=devstream")
            assert dev.call("GET", local.SESSION).json()["can_publish"]
            assert all(cookie.path == "/api/publishing/v1" for cookie in dev.cookies)
            item = dev.upload("local.csv", b"id,value\n1,42\n")
            saved = dev.save(item["workspace"], "Local example")
            assert dev.reopen(saved["dataset_id"])["full_data"] == [{"id": 1, "value": 42}]
            receipt, content = release_report(dev, "Local example")
            assert receipt["publisher_actor_id"] == "dev"
            admin.call("GET", "/?app=admin")
            assert admin.call("GET", local.SESSION).json()["can_admin"]
            assert all(cookie.path == "/api/publishing/v1" for cookie in admin.cookies)
            path = "/api/publishing/v1/admin"
            for denied in (reader, dev):
                denied.call("GET", path + "/accounts", 403)
            assert len(admin.call("GET", path + "/accounts").json()["accounts"]) == 3
            services = admin.call("GET", path + "/monitoring").json()["services"]
            assert [row["state"] for row in services] == ["healthy"] * 3, services
            item = admin.upload("admin.csv", b"id,value\n1,45\n")
            saved = admin.save(item["workspace"], "Administrator")
            assert admin.reopen(saved["dataset_id"])["full_data"][0]["value"] == 45
            own, _ = release_report(admin, "Private")
            assert own["publisher_actor_id"] == "admin"
            admin.call("POST", path + "/accounts/dev", json={"can_publish": False})
            dev.call("POST", REPORTS + "/review", 403)
            admin.call("POST", path + "/accounts/dev", json={"can_publish": True})
            reader.url = portal
            report = REPORTS + "/" + receipt["publication_id"]
            assert reader.call("GET", report).json()["title"] == "Local example"
            assert reader.call("GET", report + "/assets/excel").content == content
            print("Local Hub, admin health and permissions, both publishers, save/reopen and reader download passed", ports)
        return True

    local.launch(options, tmp_path, [sys.executable, "-m", "backend.publishing_portal", "--settings", str(settings)],
                 workspace=backend, on_ready=ready.append, wait_for_stop=stop_when_verified)
    assert ready
