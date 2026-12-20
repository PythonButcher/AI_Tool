"""Use the same actor names in two tenants and an extra reader without grants."""

from contextlib import closing
import sqlite3

import pytest

from launch_readiness.storage import tenant_accounts
from tests.test_publishing_portal_reports import running_portal
from .support import ACCOUNTS, Client, DATA, REPORTS, provision, release_report, tenant_api


def denied(client, method, path, status, code, **options):
    response = client.call(method, path, status, **options)
    body = response.json()
    error = body.get("error")
    assert (error["code"] if isinstance(error, dict) else body["code"]) == code
    assert set(body) <= {"code", "error"}
    assert all(marker not in response.content for marker in (b"secret", b"00019", b"private-ledger"))


def test_devstream_publisher_boundary_and_scoped_export(tmp_path):
    with tenant_api(tmp_path / "north") as (url, passwords), Client(url, passwords, "dev") as north:
        uploaded = north.upload("north.csv", b"label,amount\nnorth-secret,74\n")
        source = uploaded["source"]["source_id"]
        dataset = north.save(uploaded["workspace"], "North private-ledger")["dataset_id"]
        direct = f"{DATA}/datasets/{dataset}/open"
        export = f"/api/export?dataset_id={dataset}&format=csv"
        assert north.reopen(dataset)["full_data"] == [{"label": "north-secret", "amount": 74}]
        assert north.call("GET", export).content.splitlines() == [b"label,amount", b"north-secret,74"]
        assert north.call("GET", f"/api/data-sources/{source}").json()["source"]["source_id"] == source
        north.call("POST", "/api/bypass_cleaning", json={})
        assert b"north-secret" in north.call("GET", "/api/export").content
        for actor in (None, "user", "excluded"):
            status, code = (403, "publish_forbidden") if actor else (401, "authentication_required")
            with Client(url, passwords, actor) as client:
                for path in (DATA + "/datasets", DATA + "/list", DATA + "/" + source,
                             "/api/data-sources", "/api/data-sources/" + source, export, "/api/export"):
                    denied(client, "GET", path, status, code)
                for path in (direct, DATA + "/saved-datasets", DATA + "/fetch_rows",
                             "/api/upload", "/api/analytics/query"):
                    denied(client, "POST", path, status, code, json={"dataset_ids": [source]})
        north.headers.pop("X-Datastream-CSRF")
        denied(north, "POST", direct, 403, "csrf_required", json={})
        north.call("POST", direct, json={}, headers={"Origin": url})
        denied(north, "POST", DATA + "/register", 404, "unavailable_in_staging", json={})
        cookies = north.cookies.copy()

    with tenant_api(tmp_path / "south", "south") as (url, passwords), Client(url, passwords, "dev") as south:
        item = south.upload("south.csv", b"label,amount\nsouth-secret,11\n")
        own = south.save(item["workspace"], "South")["dataset_id"]
        assert [d["dataset_id"] for d in south.call("GET", DATA + "/datasets").json()["datasets"]] == [own]
        assert b"south-secret" in south.call("GET", "/api/export?dataset_id=" + own).content
        denied(south, "POST", direct, 404, "saved_dataset_not_found", json={})
        denied(south, "GET", export, 404, "saved_dataset_not_found")
        denied(south, "GET", "/api/data-sources/" + source, 404, "source_not_found")
        with Client(url) as stranger:
            stranger.cookies.update(cookies)
            denied(stranger, "GET", DATA + "/datasets", 401, "authentication_required")
    (tmp_path / "north" / ACCOUNTS).write_bytes((tmp_path / "south" / ACCOUNTS).read_bytes())
    with pytest.raises(ValueError, match="not bound"):
        tenant_accounts(tmp_path / "north", initialize=True)


def test_reports_verify_tenant_current_grant_and_pinned_grant(tmp_path):
    # Two real identity providers intentionally share one release DB. File separation
    # alone cannot satisfy these assertions.
    releases = tmp_path / "releases.db"
    a, b = tmp_path / "a", tmp_path / "b"
    first, second = provision(a), provision(b, "south")
    with (running_portal(a / ACCOUNTS, a / "approvals.db", releases) as origin,
          running_portal(b / ACCOUNTS, b / "approvals.db", releases) as other,
          Client(origin, first, "dev") as dev, Client(origin, first, "user") as reader,
          Client(origin, first, "excluded") as excluded, Client(origin) as anonymous,
          Client(other, second, "dev") as foreign_dev, Client(other, second, "user") as foreign):
        head, old_bytes = release_report(dev, "north-secret v1")
        latest, new_bytes = release_report(dev, "north-secret v2", previous=head)
        elsewhere, _ = release_report(foreign_dev, "south-secret")
        current = REPORTS + "/" + head["publication_id"]
        pinned = current + "/versions/" + head["version_id"]
        asset = "/assets/excel"
        assert reader.call("GET", current).json()["title"] == "north-secret v2"
        assert reader.call("GET", pinned).json()["title"] == "north-secret v1"
        assert reader.call("GET", current + asset).content == new_bytes
        assert reader.call("GET", pinned + asset).content == old_bytes
        for client, receipt in ((reader, latest), (foreign, elsewhere)):
            listing = client.call("GET", REPORTS).json()["reports"]
            assert [item["version_id"] for item in listing] == [receipt["version_id"]]
        denied(reader, "GET", REPORTS + "/" + elsewhere["publication_id"], 404, "release_not_found")
        for client in (dev, excluded, foreign_dev):
            assert client.call("GET", REPORTS).json() == {"reports": []}
        denied(anonymous, "GET", REPORTS, 401, "authentication_required")
        for path in (current, pinned, current + asset, pinned + asset):
            denied(anonymous, "GET", path, 401, "authentication_required")
            for client in (dev, excluded, foreign, foreign_dev):
                denied(client, "GET", path, 404, "release_not_found")
        for path in (REPORTS + "/review", REPORTS + "/releases"):
            denied(anonymous, "POST", path, 401, "authentication_required")
            for client in (reader, excluded, foreign):
                denied(client, "POST", path, 403, "publish_forbidden")

        def revoke(receipt):
            with closing(sqlite3.connect(releases)) as db, db:
                assert db.execute("DELETE FROM view_grants WHERE version_id=? AND actor_id='user'",
                                  (receipt["version_id"],)).rowcount == 1

        revoke(latest)
        assert reader.call("GET", REPORTS).json() == {"reports": []}
        for path in (current, pinned, current + asset, pinned + asset):
            denied(reader, "GET", path, 404, "release_not_found")
        with closing(sqlite3.connect(releases)) as db, db:
            db.execute("INSERT INTO view_grants VALUES (?, 'user')", (latest["version_id"],))
        revoke(head)
        assert reader.call("GET", current + asset).content == new_bytes
        for path in (pinned, pinned + asset):
            denied(reader, "GET", path, 404, "release_not_found")
