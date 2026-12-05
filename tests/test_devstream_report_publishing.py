from contextlib import closing, contextmanager
from datetime import date
from hashlib import sha256
from io import BytesIO
import json
from threading import Thread
from urllib.parse import urlsplit

from openpyxl import load_workbook
import pandas as pd
import requests
from werkzeug.serving import make_server

from backend.app import create_app
from backend.db import backend_db
from backend.devstream_reports import API
from backend.publishing_portal import provision_test_accounts
from backend.services import workspace_context
from tests.run_datastream_platform_browser import make_report_files
from tests.test_publishing_portal_reports import REPORTS, login, running_portal


@contextmanager
def running_devstream(app):
    server = make_server("127.0.0.1", 0, app)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()


def test_devstream_releases_survive_shutdown(tmp_path, monkeypatch):
    monkeypatch.setattr(backend_db, "DB_PATH", str(tmp_path / "devstream.db"))
    monkeypatch.setattr(backend_db, "_SCHEMA_READY", False)
    monkeypatch.setattr(workspace_context, "MANAGED_UPLOAD_ROOT", tmp_path / "managed")
    settings, approvals, releases = (tmp_path / name for name in ("accounts.json", "approvals.db", "reports.db"))
    passwords = provision_test_accounts(settings)
    monkeypatch.setenv("DATASTREAM_ACCOUNT_SETTINGS", str(settings))
    monkeypatch.setenv("DATASTREAM_REPORT_APPROVALS", str(approvals))
    monkeypatch.setenv("DATASTREAM_PORTAL_UI_PORT", "5174")
    source_path = tmp_path / "ledger.table.json"
    ledger = pd.DataFrame([
        {"account": "00047", "expression": "=1+1", "amount": 125.75, "booked": "2026-11-30", "scope": "approved"},
        {"account": "00048", "expression": "#N/A", "amount": 99.0, "booked": "2026-12-01", "scope": "private"},
    ])
    ledger.to_json(source_path, orient="table", index=False)
    with closing(backend_db.get_db_connection()) as db, db:
        db.execute("INSERT INTO datahub_datasets (id, name, path) VALUES (?, ?, ?)", ("ledger", "Ledger", str(source_path)))

    columns = [{"field": name, "id": name, "label": name.capitalize(), "type": kind} for name, kind in
               [("account", "text"), ("expression", "text"), ("amount", "decimal"), ("booked", "date")]]
    filters = [{"field": "scope", "operator": "eq", "value": "approved"}]
    workbook_selection = {"source": {"kind": "datahub", "dataset_id": "ledger", "filters": filters}, "title": "Ledger workbook",
                          "scope_label": "Approved ledger entries", "as_of": "2026-11-30", "columns": columns, "format": "excel"}

    with running_portal(settings, approvals, releases) as portal, requests.Session() as dev, requests.Session() as reader:
        monkeypatch.setenv("DATASTREAM_PUBLISHING_PORT", str(urlsplit(portal).port))
        app = create_app({"TESTING": True})
        with app.test_client() as client:
            upload = client.post("/api/upload", data={"file": (
                BytesIO(b"account,amount\nA-47,125.75\n"), "ledger.csv",
            )})
            assert upload.status_code == 200, upload.json
            workspace = upload.json["workspace"]
            saved = client.post("/api/datahub/saved-datasets", json={
                "request_id": "producer-test", "name": "Saved ledger", "kind": "source",
                "workspace_id": workspace["workspace_id"], "workspace_version": workspace["version"],
                "source_id": workspace["primary_source_id"],
            })
            assert saved.status_code == 201, saved.json
            named_id = saved.json["dataset"]["dataset_id"]
        login(dev, portal, passwords, "dev")
        login(reader, portal, passwords, "user")
        with running_devstream(app) as devstream:
            root = f"{devstream}{API}"

            def review(selection, rdl=None, client=dev):
                return client.post(
                    f"{root}/review", files=[("command", (None, json.dumps(selection))),
                                             *([("rdl", rdl)] if rdl else [])], timeout=10,
                )

            def release(prepared, confirm=False):
                return dev.post(f"{root}/reviews/{prepared['review_id']}/release",
                                json={"confirm_snapshot": confirm}, timeout=10)

            assert review(workbook_selection, client=reader).status_code == 403
            missing_csrf = dev.post(f"{root}/review", headers={"X-Datastream-CSRF": "wrong"}, timeout=5)
            assert missing_csrf.status_code == 403
            named = {**workbook_selection, "source": {"kind": "datahub", "dataset_id": named_id},
                     "columns": [columns[0], columns[2]]}
            response = review(named)
            assert response.status_code == 200, response.text
            assert response.json()["selection"]["saved_revision"] == 1
            assert response.json()["preview"]["rows"] == [["A-47", "125.75"]]
            response = review(workbook_selection)
            assert response.status_code == 200, response.text
            stale = response.json()
            assert stale["preview"]["rows"] == [["00047", "=1+1", "125.75", "2026-11-30"]]
            ledger.loc[0, "amount"] = 126.75
            ledger.to_json(source_path, orient="table", index=False)
            assert release(stale).json()["code"] == "selection_changed"

            response = review(workbook_selection)
            assert response.status_code == 200, response.text
            approved_workbook = response.json()
            original_post = requests.Session.post

            def lose_release_response(client, url, *args, **kwargs):
                result = original_post(client, url, *args, **kwargs)
                if url == f"{portal}{REPORTS}/releases":
                    assert result.status_code == 201
                    raise requests.ReadTimeout("The first release receipt was lost")
                return result

            with monkeypatch.context() as lost_receipt:
                lost_receipt.setattr(requests.Session, "post", lose_release_response)
                assert release(approved_workbook).json()["code"] == "portal_unavailable"
            result = release(approved_workbook)
            assert result.status_code == 201, result.text
            workbook_receipt = result.json()
            assert release(approved_workbook).json() == workbook_receipt

            # Protect a selected Analytics page, including the exact filter and query options.
            execution = {"source": {"kind": "datahub", "id": "ledger"},
                         "query": {"mode": "rows", "columns": [item["field"] for item in columns], "filters": filters}}
            result = dev.post(f"{devstream}/api/analytics/query", json=execution, timeout=10)
            assert result.status_code == 200, result.text
            analytics = {**workbook_selection, "title": "Ledger report definition", "format": "rdl", "include_snapshot": True,
                         "source": {"kind": "analytics", "result_fingerprint": result.json()["result_fingerprint"], **execution}}
            rdl = make_report_files()["rdl"]
            changed = {**analytics, "source": {**analytics["source"], "query": {**execution["query"], "filters": []}}}
            assert review(changed, rdl).json()["code"] == "selection_changed"
            response = review(analytics, rdl)
            assert response.status_code == 200, response.text
            approved_rdl = response.json()
            assert approved_rdl["snapshot_sha256"]
            assert release(approved_rdl).json()["code"] == "snapshot_confirmation_required"
            result = release(approved_rdl, confirm=True)
            assert result.status_code == 201, result.text
            rdl_receipt = result.json()

        def reader_report(receipt):
            stable = f"{REPORTS}/{receipt['publication_id']}"
            pinned = f"{stable}/versions/{receipt['version_id']}"
            assert urlsplit(receipt["stable_url"]).path == stable.replace(REPORTS, "/publications")
            assert urlsplit(receipt["pinned_url"]).path == pinned.replace(REPORTS, "/publications")
            current = reader.get(f"{portal}{stable}", timeout=5)
            exact = reader.get(f"{portal}{pinned}", timeout=5)
            assert current.status_code == exact.status_code == 200
            assert current.json() == exact.json()
            assert requests.get(f"{portal}{pinned}", timeout=5).status_code == 401
            return exact.json(), pinned

        reports = reader.get(f"{portal}{REPORTS}", timeout=5).json()["reports"]
        assert {item["publication_id"] for item in reports} == {workbook_receipt["publication_id"], rdl_receipt["publication_id"]}
        _, workbook_path = reader_report(workbook_receipt)
        download = reader.get(f"{portal}{workbook_path}/assets/excel", timeout=5)
        assert sha256(download.content).hexdigest() == approved_workbook["assets"][0]["sha256"]
        workbook = load_workbook(BytesIO(download.content), data_only=False)
        sheet = workbook.active
        assert [sheet.cell(2, index).value for index in range(1, 5)] == ["00047", "=1+1", 126.75, date(2026, 11, 30)]
        assert sheet["B2"].data_type == "s"
        report, rdl_path = reader_report(rdl_receipt)
        assert report["snapshot"]["rows"] == approved_rdl["preview"]["rows"]
        assert reader.get(f"{portal}{rdl_path}/assets/rdl", timeout=5).content == rdl[1]
