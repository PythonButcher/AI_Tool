from contextlib import closing, contextmanager
from hashlib import sha256
from io import BytesIO
import json
import sqlite3
from threading import Thread
from zipfile import ZipFile

import pytest
import requests
from openpyxl import Workbook
from werkzeug.serving import make_server

from backend.publishing_portal import create_pilot_app, provision_test_accounts
from publishing_portal.backend.report_assets import MIB, inspect_asset
from publishing_portal.backend import snapshots
from publishing_portal.backend.snapshots import PortalError
from tests.run_datastream_platform_browser import make_report_files


API = "/api/publishing/v1"
REPORTS = f"{API}/reports"


@pytest.fixture
def report_content():
    return make_report_files()


@pytest.fixture
def command():
    return {
        "package": {
            "title": "Approved November ledger", "scope_label": "Two approved ledger entries",
            "as_of": "2026-11-30", "source_app": "devstream", "source_id": "private-ledger-reference",
            "source_revision": sha256(b"approved ledger revision").hexdigest(),
        },
        "view_actor_ids": ["user"],
    }


@contextmanager
def running_portal(settings, approvals, releases):
    svc = make_server("127.0.0.1", 0, create_pilot_app(settings, approvals, releases))
    worker = Thread(target=svc.serve_forever, daemon=True)
    worker.start()
    try:
        yield f"http://127.0.0.1:{svc.server_port}"
    finally:
        svc.shutdown()
        worker.join(timeout=5)
        svc.server_close()


def login(session, base, passwords, username):
    result = session.post(f"{base}{API}/test-session", timeout=5,
                          json={"username": username, "password": passwords[username]},
                          headers={"X-Datastream-Test-Login": "1"})
    result.raise_for_status()
    session.headers["X-Datastream-CSRF"] = result.json()["csrf_token"]


def post_report(session, base, operation, command, assets, key=None):
    # Requests emits multipart only when a files part is present. A None filename
    # sends the command as a text field and supports snapshot-only reports too.
    return session.post(
        f"{base}{REPORTS}/{operation}", timeout=5,
        files=[("command", (None, json.dumps(command))), *assets.items()],
        headers={"Idempotency-Key": key} if key else {},
    )


def test_report_contract_over_loopback(tmp_path, report_content, command):
    settings, approvals, releases = (tmp_path / name for name in ("settings.json", "approvals.db", "releases.db"))
    passwords = provision_test_accounts(settings)
    # An authenticated foreign tenant can neither create a report nor see the local reader's reports.
    private_settings = json.loads(settings.read_text())
    token = "a" * 43
    private_settings["credentials"].append({
        "tenant_id": "foreign", "actor_id": "dev", "can_publish": True,
        "token_sha256": sha256(token.encode()).hexdigest(),
    })
    settings.write_text(json.dumps(private_settings))

    with requests.Session() as dev, requests.Session() as reader, running_portal(settings, approvals, releases) as base:
        login(dev, base, passwords, "dev")
        login(reader, base, passwords, "user")
        assert reader.get(base + REPORTS, timeout=5).json() == {"reports": []}
        assert requests.get(base + REPORTS, timeout=5).status_code == 401
        assert post_report(reader, base, "review", command, report_content).json()["code"] == "publish_forbidden"
        with requests.Session() as foreign:
            foreign.headers["Authorization"] = f"Bearer {token}"
            assert post_report(foreign, base, "review", command, report_content).status_code == 403
        csrf = dev.headers.pop("X-Datastream-CSRF")
        assert post_report(dev, base, "review", command, report_content).json()["code"] == "csrf_required"
        dev.headers["X-Datastream-CSRF"] = csrf
        forbidden = {**command, "view_actor_ids": ["dev", "user"]}
        assert post_report(dev, base, "review", forbidden, report_content).json()["code"] == "report_recipient_forbidden"
        review = post_report(dev, base, "review", command, report_content)
        assert review.status_code == 200, review.text
        assert reader.get(base + REPORTS, timeout=5).json() == {"reports": []}
        assert "private-ledger-reference" not in review.text
        reviewed = {**command, "review_token": review.json()["review_token"]}
        changed = {**report_content, "rdl": ("Ledger.rdl", report_content["rdl"][1] + b"\n")}
        assert post_report(dev, base, "releases", reviewed, changed, "first").json()["code"] == "report_review_changed"
        published = post_report(dev, base, "releases", reviewed, report_content, "first")
        assert published.status_code == 201, published.text
        receipt = published.json()
        stable = f"{REPORTS}/{receipt['publication_id']}"
        pinned = f"{stable}/versions/{receipt['version_id']}"
        assert dev.get(base + stable, timeout=5).status_code == 404
        assert requests.get(base + pinned, headers={"Authorization": f"Bearer {token}"}, timeout=5).status_code == 404
        assert requests.get(base + pinned + "/assets/rdl", timeout=5).status_code == 401
        assert dev.get(base + pinned + "/assets/rdl", timeout=5).status_code == 404
        listing = reader.get(base + REPORTS, timeout=5).json()["reports"]
        assert len(listing) == 1 and listing[0]["source_app"] == "devstream"
        assert "workbook" not in listing[0]["assets"][0]
        detail = reader.get(base + pinned, timeout=5).json()
        assert detail == reader.get(base + stable, timeout=5).json()
        assert "source_revision" not in detail
        assert detail["assets"][0]["workbook"]["sheets"][0]["rows"][1] == [
            "00019", 12.5, "2026-11-30T00:00:00", None,
        ]
        assert detail["assets"][1]["definition"] == {"schema_version": "2016", "parameter_names": ["Period"]}
        for item in detail["assets"]:
            asset = reader.get(base + pinned + f"/assets/{item['asset_id']}", timeout=5)
            assert asset.status_code == 200
            assert asset.content == report_content[item["kind"]][1]
            assert asset.headers["Content-Disposition"] == f"attachment; filename={item['filename']}"
            assert asset.headers["X-Content-Type-Options"] == "nosniff"
            assert asset.headers["Cache-Control"] == "private, no-store"
            assert sha256(asset.content).hexdigest() == item["sha256"]
        assert post_report(dev, base, "releases", reviewed, changed, "first").json()["code"] == "idempotency_conflict"

        update = {**command, "publication_id": receipt["publication_id"],
                  "expected_current_version_id": receipt["version_id"]}
        second_review = post_report(dev, base, "review", update, changed).json()
        update["review_token"] = second_review["review_token"]
        with closing(sqlite3.connect(releases)) as db, db:
            db.execute("CREATE TRIGGER fail_asset BEFORE INSERT ON report_assets BEGIN SELECT RAISE(ABORT, 'failed'); END")
        assert post_report(dev, base, "releases", update, changed, "update").status_code == 503
        assert reader.get(base + stable, timeout=5).json()["version_id"] == receipt["version_id"]
        with closing(sqlite3.connect(releases)) as db, db:
            db.execute("DROP TRIGGER fail_asset")
            assert db.execute("SELECT count(*) FROM report_assets").fetchone()[0] == 2
        new_receipt = post_report(dev, base, "releases", update, changed, "update").json()
        assert new_receipt["version_id"] != receipt["version_id"]
        assert post_report(dev, base, "releases", update, changed, "stale").json()["code"] == "version_conflict"
        assert post_report(dev, base, "releases", reviewed, report_content, "first").json() == receipt

    with requests.Session() as reader, running_portal(settings, approvals, releases) as base:
        login(reader, base, passwords, "user")
        assert reader.get(base + stable + "/assets/rdl", timeout=5).content == changed["rdl"][1]
        assert reader.get(base + pinned + "/assets/rdl", timeout=5).content == report_content["rdl"][1]
        with closing(sqlite3.connect(releases)) as db, db:
            approved_bytes = report_content["rdl"][1]
            damaged_bytes = bytes([approved_bytes[0] ^ 1]) + approved_bytes[1:]
            db.execute(
                "UPDATE report_assets SET content = ? WHERE version_id = ? AND asset_id = 'rdl'",
                (damaged_bytes, receipt["version_id"]),
            )
        assert reader.get(base + pinned + "/assets/rdl", timeout=5).json()["code"] == "storage_unavailable"
        with closing(sqlite3.connect(releases)) as db, db:
            db.execute("DELETE FROM view_grants WHERE version_id = ?", (new_receipt["version_id"],))
        assert reader.get(base + pinned, timeout=5).status_code == 404
        assert reader.get(base + pinned + "/assets/rdl", timeout=5).status_code == 404
        assert reader.get(base + REPORTS, timeout=5).json() == {"reports": []}


@pytest.mark.parametrize("suffix", [
    b"<Code>embedded script</Code>",
    b"<ConnectionProperties><ConnectString>secret</ConnectString></ConnectionProperties>",
    b"<DataSourceCredentials />",
    b"<?custom content?>",
])
def test_rejects_unsupported_rdl(report_content, suffix):
    rdl = report_content["rdl"][1].replace(b"</Report>", suffix + b"</Report>")
    with pytest.raises(PortalError, match="supported format"):
        inspect_asset("rdl", "Ledger.rdl", rdl)


def test_rejects_dtd_archives_mislabeled_files_and_size_limits(report_content):
    with pytest.raises(PortalError, match="supported format"):
        inspect_asset("rdl", "Ledger.rdl", b"<!DOCTYPE Report [<!ENTITY secret 'private'>]><Report/>")
    with pytest.raises(PortalError, match="format limit"):
        inspect_asset("rdl", "Ledger.rdl", b"x" * (MIB + 1))
    with pytest.raises(PortalError, match="supported format"):
        inspect_asset("excel", "Ledger.xlsx", report_content["rdl"][1])
    with pytest.raises(PortalError, match="safe filename"):
        inspect_asset("excel", "../Ledger.xlsx", report_content["excel"][1])
    for path, content in (
        ("xl/vbaProject.bin", b"embedded"),
        ("xl/large.xml", b"x" * (12 * MIB + 1)),
        ("custom/rels.xml", b'<Relationships xmlns="rels"><Relationship TargetMode="External"/></Relationships>'),
    ):
        expanded = BytesIO(report_content["excel"][1])
        with ZipFile(expanded, "a") as workbook:
            workbook.writestr(path, content, compress_type=8)
        with pytest.raises(PortalError, match="supported format"):
            inspect_asset("excel", "Ledger.xlsx", expanded.getvalue())


def test_workbook_preview_reports_sparse_extent_and_hides_unavailable_sheets():
    workbook = Workbook()
    sheet = workbook.active
    sheet["A1"] = "00019"
    sheet["AZ310"] = "outside the preview"
    workbook.create_sheet("Hidden").sheet_state = "hidden"
    stream = BytesIO()
    workbook.save(stream)
    sheets = inspect_asset("excel", "Ledger.xlsx", stream.getvalue()).metadata["workbook"]["sheets"]
    visible, hidden = sheets
    assert visible["row_count"] == 310 and visible["column_count"] == 52 and visible["truncated"]
    assert len(visible["rows"]) == 200 and len(visible["rows"][0]) == 30
    assert visible["rows"][0][0] == "00019"
    assert hidden["rows"] is None and hidden["row_count"] is None


def test_multipart_and_private_storage_limits(tmp_path, report_content, command, monkeypatch):
    settings, approvals, releases = (tmp_path / name for name in ("settings.json", "approvals.db", "releases.db"))
    passwords = provision_test_accounts(settings)
    client = create_pilot_app(settings, approvals, releases).test_client()
    session = client.post(
        f"{API}/test-session", headers={"X-Datastream-Test-Login": "1"},
        json={"username": "dev", "password": passwords["dev"]},
    )
    headers = {"X-Datastream-CSRF": session.json["csrf_token"], "Idempotency-Key": "quota"}

    def send(operation, reviewed_command, files):
        attachments = {kind: (BytesIO(content), filename) for kind, (filename, content) in files.items()}
        return client.post(
            f"{REPORTS}/{operation}", data={"command": json.dumps(reviewed_command), **attachments},
            headers=headers, content_type="multipart/form-data",
        )

    oversized_request = send("review", command, {"excel": ("Ledger.xlsx", b"x" * (10 * MIB))})
    assert oversized_request.status_code == 413 and oversized_request.json["code"] == "request_too_large"
    oversized_asset = send("review", command, {"excel": ("Ledger.xlsx", b"x" * (8 * MIB + 1))})
    assert oversized_asset.status_code == 413 and oversized_asset.json["code"] == "asset_size_invalid"

    review = send("review", command, report_content)
    assert review.status_code == 200
    reviewed = {**command, "review_token": review.json["review_token"]}
    with monkeypatch.context() as limited:
        limited.setattr(snapshots, "REPORT_STORAGE_LIMIT", 1)
        response = send("releases", reviewed, report_content)
        assert response.status_code == 422 and response.json["code"] == "report_storage_limit"
        with closing(sqlite3.connect(releases)) as db:
            assert db.execute("SELECT count(*) FROM release_requests").fetchone()[0] == 0
    assert send("releases", reviewed, report_content).status_code == 201


def test_legacy_snapshot_migrates_and_can_accompany_report(tmp_path, command, report_content):
    settings, approvals, releases = (tmp_path / name for name in ("settings.json", "approvals.db", "releases.db"))
    passwords = provision_test_accounts(settings)
    with requests.Session() as dev, running_portal(settings, approvals, releases) as base:
        login(dev, base, passwords, "dev")
        slipstream = {"source": "slipstream_export", "title": "Legacy ledger",
                      "scope_label": "One ledger entry", "as_of": "2026-11-30", "csv": "Account,Amount\n00019,12.50\n"}
        approval_url = f"{base}{API}/selections"
        preview = dev.post(f"{approval_url}/preview", json={"selection": slipstream}, timeout=5).json()
        approval = dev.post(f"{approval_url}/approve", timeout=5, json={
            "selection": slipstream, "reviewed_sha256": preview["reviewed_sha256"],
        }).json()
        approval_id = approval["approval_id"]
        old_receipt = dev.post(f"{base}{API}/releases", timeout=5, headers={"Idempotency-Key": "legacy"}, json={
            "approval_id": approval_id, "view_actor_ids": ["user"],
        }).json()
    with closing(sqlite3.connect(releases)) as db, db:
        db.execute("DROP TABLE report_assets")
        db.execute("DROP TABLE report_packages")

    with requests.Session() as dev, requests.Session() as reader, running_portal(settings, approvals, releases) as base:
        login(dev, base, passwords, "dev")
        login(reader, base, passwords, "user")
        legacy = f"{base}{REPORTS}/{old_receipt['publication_id']}"
        old_path = f"{base}{API}/publications/{old_receipt['publication_id']}"
        assert reader.get(legacy, timeout=5).json()["snapshot"]["rows"] == [["00019", "12.50"]]
        assert reader.get(old_path, timeout=5).json()["manifest"] == preview["manifest"]
        command["package"]["snapshot_approval_id"] = approval_id
        for key, assets in (("snapshot-only", {}), ("combined", {"rdl": report_content["rdl"]})):
            review = post_report(dev, base, "review", command, assets).json()
            assert review["snapshot_sha256"]
            reviewed = {**command, "review_token": review["review_token"]}
            receipt = post_report(dev, base, "releases", reviewed, assets, key).json()
            detail = reader.get(f"{base}{REPORTS}/{receipt['publication_id']}", timeout=5).json()
            assert detail["has_snapshot"] is True and "source" not in detail["snapshot"]
            assert detail["snapshot"]["rows"] == [["00019", "12.50"]]
            assert [entry["kind"] for entry in detail["assets"]] == list(assets)
