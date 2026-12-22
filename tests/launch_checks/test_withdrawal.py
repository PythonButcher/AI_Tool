"""Verify all library, snapshot and download routes before and after a durable withdrawal."""

from contextlib import closing
from io import BytesIO
import sqlite3

from openpyxl import Workbook

from tests.test_publishing_portal_reports import running_portal
from .support import ACCOUNTS, Client, PUBLISHING, REPORTS, provision, release_report


def workbook(value):
    output = BytesIO()
    book = Workbook()
    book.active.append(["Version"])
    book.active.append([value])
    book.save(output)
    return "version.xlsx", output.getvalue()


def test_owner_withdraws_only_expected_head(tmp_path):
    releases = tmp_path / "releases.db"
    north, south = tmp_path / "north", tmp_path / "south"
    passwords, other = provision(north), provision(south, "south")
    args = north / ACCOUNTS, north / "approvals.db", releases
    with (running_portal(*args) as url, running_portal(south / ACCOUNTS, south / "approvals.db", releases) as foreign,
          Client(url, passwords, "dev") as owner, Client(url, passwords, "admin") as admin,
          Client(url, passwords, "user") as reader, Client(url) as anon, Client(foreign, other, "dev") as outsider):
        selection = dict(source="slipstream_export", title="Orders", scope_label="Export", as_of="2026-06-30",
                         csv="Account,Amount\r\n00019,12.30\r\n")
        path = PUBLISHING + "/selections"
        preview = owner.call("POST", path + "/preview", json={"selection": selection}).json()
        approval = owner.call("POST", path + "/approve", 201, json={
            "selection": selection, "reviewed_sha256": preview["reviewed_sha256"],
        }).json()["approval_id"]
        first, old = release_report(owner, "First", approval, attachment=workbook(1))
        latest, new = release_report(owner, "Latest", approval, previous=first, attachment=workbook(2))
        unrelated, _ = release_report(owner, "Separate")
        assert old != new
        current = REPORTS + "/" + first["publication_id"]
        withdraw = current + "/withdraw"
        body = {"expected_current_version_id": latest["version_id"]}
        owner.call("POST", withdraw, 409, json={"expected_current_version_id": first["version_id"]})
        owner.call("POST", withdraw, 403, json=body, headers={"X-Datastream-CSRF": ""})
        for client, status in ((anon, 401), (reader, 403), (admin, 404), (outsider, 404)):
            client.call("POST", withdraw, status, json=body)
        paths = []
        for suffix, content in (("", new), ("/versions/" + latest["version_id"], new),
                                ("/versions/" + first["version_id"], old)):
            link = current + suffix
            asset = link + "/assets/excel"
            snapshot = link.replace("/reports/", "/publications/")
            assert reader.call("GET", link).json()["snapshot"]["rows"]
            assert reader.call("GET", asset).content == content
            assert reader.call("GET", snapshot).json()["manifest"]["rows"]
            paths.extend([link, asset, snapshot])

        def check_closed(client):
            for location in paths:
                client.call("GET", location, 404)
            reports = client.call("GET", REPORTS).json()["reports"]
            assert [r["publication_id"] for r in reports] == [unrelated["publication_id"]]
            client.call("GET", REPORTS + "/" + unrelated["publication_id"])
            assert client.call("GET", PUBLISHING + "/publications").json()["publications"] == []

        receipt = owner.call("POST", withdraw, json=body).json()
        assert receipt["version_id"] == latest["version_id"]
        check_closed(reader)
        assert owner.call("POST", withdraw, json=body).json() == receipt
    with (running_portal(*args) as url, Client(url, passwords, "dev") as owner,
          Client(url, passwords, "user") as reader, closing(sqlite3.connect(releases)) as db):
        check_closed(reader)
        assert owner.call("POST", withdraw, json=body).json() == receipt
        assert db.execute("SELECT count(*) FROM releases").fetchone()[0] == 3
        assert db.execute("SELECT count(*) FROM report_assets").fetchone()[0] == 3
        assert db.execute("SELECT count(*) FROM snapshot_content").fetchone()[0] == 2
