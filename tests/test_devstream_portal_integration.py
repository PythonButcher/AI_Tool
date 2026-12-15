from contextlib import closing, contextmanager
from hashlib import sha256
from http.client import HTTPConnection
import json
import os
from secrets import token_urlsafe
from threading import Thread

import pandas as pd
import pytest
from werkzeug.serving import make_server

from backend.analytics.query import AnalyticsError
from backend.db import backend_db
from backend.publishing_portal import (
    ApprovalError, ApprovalSpec, ApprovalStore, create_pilot_app, encode_manifest, main,
    preview, provision_test_accounts, read_settings, reviewed_digest,
)


API = "/api/publishing/v1"


def test_datastream_test_accounts_have_separate_sessions_and_roles(tmp_path):
    settings_path = tmp_path / "test-accounts.json"
    passwords = provision_test_accounts(settings_path)
    with pytest.raises(FileExistsError):
        provision_test_accounts(settings_path)
    app = create_pilot_app(settings_path, tmp_path / "approvals.db", tmp_path / "releases.db")
    dev, user = app.test_client(), app.test_client()
    path = f"{API}/test-session"
    login_header = {"X-Datastream-Test-Login": "1"}
    login = {"username": "dev", "password": passwords["dev"]}
    assert dev.post(path, json=login).status_code == 403
    assert dev.post(path, json=login, headers={**login_header, "Host": "external.test"}).status_code == 403
    assert dev.post(path, json={**login, "password": passwords["user"]}, headers=login_header).status_code == 401
    signed_in = dev.post(path, json=login, headers=login_header)
    assert signed_in.status_code == 200
    assert "HttpOnly" in signed_in.headers["Set-Cookie"]
    assert "SameSite=Strict" in signed_in.headers["Set-Cookie"]
    assert signed_in.json["can_publish"] is True
    assert user.get(path).status_code == 401
    reader = user.post(path, json={"username": "user", "password": passwords["user"]}, headers=login_header)
    assert reader.json["can_publish"] is False
    release = {"approval_id": "missing", "view_actor_ids": ["user"]}
    assert dev.post(f"{API}/releases", json=release, headers={"Idempotency-Key": "test"}).json["code"] == "csrf_required"
    reader_headers = {"Idempotency-Key": "test", "X-Datastream-CSRF": reader.json["csrf_token"]}
    assert user.post(f"{API}/releases", json=release, headers=reader_headers).json["code"] == "publish_forbidden"
    assert user.delete(path).status_code == 403
    assert user.delete(path, headers=reader_headers).status_code == 204
    assert user.get(path).status_code == 401
    settings = json.loads(settings_path.read_text(encoding="utf-8"))
    settings["credentials"] = [account for account in settings["credentials"] if account["actor_id"] != "dev"]
    settings_path.write_text(json.dumps(settings), encoding="utf-8")
    assert dev.get(path).status_code == 401


def test_datastream_publishes_selected_devstream_and_slipstream_output(pilot):
    source, settings_file, _, _, selection, approvals, releases, _ = pilot
    settings = settings_file.parent / "test-accounts.json"
    passwords = provision_test_accounts(settings)
    app = create_pilot_app(settings, approvals, releases)

    def sign_in(client, username):
        result = client.post(f"{API}/test-session", headers={"X-Datastream-Test-Login": "1"},
                             json={"username": username, "password": passwords[username]})
        assert result.status_code == 200
        return {"X-Datastream-CSRF": result.json["csrf_token"]}

    dev, reader = app.test_client(), app.test_client()
    headers = sign_in(dev, "dev")
    reader_headers = sign_in(reader, "user")
    devstream = {key: value for key, value in selection.items() if key not in {"tenant_id", "publisher_actor_id"}}
    devstream["source"] = "devstream"
    slipstream = {
        "source": "slipstream_export", "title": "Selected ledger export",
        "scope_label": "Entries exported from the ledger", "as_of": "2026-06-30",
        "csv": 'Account,Amount,Note\r\n00019,12.30,"split, posted"\r\n',
    }
    preview_url = f"{API}/selections/preview"
    approve_url = f"{API}/selections/approve"
    assert reader.post(preview_url, json={"selection": devstream}, headers=reader_headers).status_code == 403
    assert dev.post(preview_url, json={"selection": {**devstream, "tenant_id": "other"}}, headers=headers).status_code == 400
    assert dev.post(preview_url, json={"selection": {**slipstream, "csv": "A,B\n1\n"}}, headers=headers).status_code == 422

    publications = []
    for chosen, expected in ((devstream, [["00047", "128450.00", "2026-06-30"]]),
                             (slipstream, [["00019", "12.30", "split, posted"]])):
        result = dev.post(preview_url, json={"selection": chosen}, headers=headers)
        assert result.status_code == 200
        assert result.json["manifest"]["rows"] == expected
        digest = result.json["reviewed_sha256"]
        changed = {"selection": {**chosen, "scope_label": "A different choice"}, "reviewed_sha256": digest}
        assert dev.post(approve_url, json=changed, headers=headers).json["code"] == "selection_changed"
        approved = dev.post(approve_url, json={"selection": chosen, "reviewed_sha256": digest}, headers=headers)
        assert approved.status_code == 201
        released = dev.post(f"{API}/releases", headers={**headers, "Idempotency-Key": chosen["source"]},
                            json={"approval_id": approved.json["approval_id"], "view_actor_ids": ["user"]})
        assert released.status_code == 201
        stable = f"{API}/publications/{released.json['publication_id']}"
        pinned = f"{stable}/versions/{released.json['version_id']}"
        assert dev.get(stable).status_code == 404
        publications.append((stable, pinned, result.json["manifest"]))

    source.unlink()
    reopened = create_pilot_app(settings, approvals, releases).test_client()
    for stable, pinned, manifest in publications:
        assert reopened.get(stable).status_code == 401
        sign_in(reopened, "user")
        assert reopened.get(stable).json["manifest"] == manifest
        assert reopened.get(pinned).json["manifest"] == manifest
        assert reopened.delete(f"{API}/test-session", headers={"X-Datastream-CSRF": reopened.get(f"{API}/test-session").json["csrf_token"]}).status_code == 204


@pytest.fixture
def pilot(tmp_path, monkeypatch):
    monkeypatch.setattr(backend_db, "DB_PATH", str(tmp_path / "datahub.sqlite3"))
    monkeypatch.setattr(backend_db, "_SCHEMA_READY", False)
    source = tmp_path / "ledger.table.json"
    pd.DataFrame([
        {"account": "00047", "amount": "128450.00", "date": "2026-06-30", "visibility": "approved", "private": "internal memo"},
        {"account": "00048", "amount": "0.25", "date": "2026-06-30", "visibility": "private", "private": "confidential"},
    ]).to_json(source, orient="table", index=False)
    connection = backend_db.get_db_connection()
    try:
        with connection:
            connection.execute(
                "INSERT INTO datahub_datasets (id, name, path) VALUES (?, ?, ?)",
                ("ledger", "June ledger", str(source)),
            )
    finally:
        connection.close()

    identities = [
        ("publisher", "local-finance", "analyst", True),
        ("reader", "local-finance", "reviewer", False),
        ("ungranted", "local-finance", "someone-else", False),
        ("other_tenant", "other", "reviewer", False),
        ("other_publisher", "other", "analyst", True),
    ]
    tokens = {key: token_urlsafe(32) for key, *_ in identities}
    settings_file = tmp_path / "settings.json"
    settings = {
        "schema_version": 1,
        "credentials": [
            {"tenant_id": tenant, "actor_id": actor, "can_publish": publish,
             "token_sha256": sha256(tokens[key].encode("ascii")).hexdigest()}
            for key, tenant, actor, publish in identities
        ],
        "datahub_tenants": {"ledger": "local-finance"},
    }
    settings_file.write_text(json.dumps(settings), encoding="utf-8")
    spec_file = tmp_path / "approval.json"
    spec = {
        "tenant_id": "local-finance", "publisher_actor_id": "analyst", "dataset_id": "ledger",
        "title": "June ledger", "scope_label": "Reviewed June entries", "as_of": "2026-06-30",
        "columns": [
            {"field": "account", "id": "account", "label": "Account", "type": "text"},
            {"field": "amount", "id": "actual", "label": "Amount", "type": "decimal"},
            {"field": "date", "id": "booked", "label": "Booked", "type": "date"},
        ],
        "filters": [{"field": "visibility", "operator": "eq", "value": "approved"}],
    }
    spec_file.write_text(json.dumps(spec), encoding="utf-8")
    return (source, settings_file, settings, spec_file, spec, tmp_path / "approvals.sqlite3", tmp_path / "releases.sqlite3", tokens)


def run_command(monkeypatch, settings_file, *args):
    monkeypatch.setattr("sys.argv", ["publishing_portal", "--settings", str(settings_file), *map(str, args)])
    main()


@contextmanager
def listening(app):
    if os.environ.get("DATASTREAM_PUBLISHING_HTTP") != "1":
        yield app.test_client()
        return
    server = make_server("127.0.0.1", 0, app)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def request(transport, method, url, token=None, body=None, **extra_headers):
    headers = {"Content-Type": "application/json", **extra_headers}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if not isinstance(transport, int):
        result = transport.open(url, method=method, json=body, headers=headers)
        return result.status_code, result.json
    conn = HTTPConnection("127.0.0.1", transport, timeout=5)
    try:
        conn.request(method, url, body=json.dumps(body) if body is not None else None, headers=headers)
        result = conn.getresponse()
        return result.status, json.loads(result.read())
    finally:
        conn.close()


def test_reviewed_datahub_approval_can_be_published_and_read(pilot, monkeypatch, capsys):
    source, settings_file, settings, spec_file, _, approvals, releases, tokens = pilot
    run_command(monkeypatch, settings_file, "preview", spec_file)
    table, reviewed = capsys.readouterr().out.splitlines()
    reviewed = reviewed.split()[-1]
    manifest = json.loads(table)
    assert manifest["rows"] == [["00047", "128450.00", "2026-06-30"]]
    assert [col["id"] for col in manifest["columns"]] == ["account", "actual", "booked"]
    assert "internal memo" not in table and "confidential" not in table

    run_command(monkeypatch, settings_file, "approve", spec_file, "--approvals", approvals, "--reviewed-sha256", reviewed)
    approval_id = capsys.readouterr().out.strip()
    # The Portal reads immutable approval bytes even if the live Data Hub source is unavailable.
    source.unlink()
    with listening(create_pilot_app(settings_file, approvals, releases)) as port:
        path = f"{API}/releases"
        body = {"approval_id": approval_id, "view_actor_ids": ["reviewer"]}
        headers = {"Idempotency-Key": "june"}
        assert request(port, "POST", path, tokens["reader"], body, **headers)[0] == 403
        assert request(port, "POST", path, tokens["other_publisher"], body, **headers)[0] == 404
        assert request(port, "POST", path, tokens["publisher"], {**body, "rows": []}, **headers)[0] == 400
        status, release = request(port, "POST", path, tokens["publisher"], body, **headers)
        assert status == 201
        assert release["publisher_actor_id"] == "analyst"

    with listening(create_pilot_app(settings_file, approvals, releases)) as port:
        stable = f"{API}/publications/{release['publication_id']}"
        pinned = f"{stable}/versions/{release['version_id']}"
        for url in (stable, pinned):
            assert request(port, "GET", url, tokens["reader"]) == (200, {**release, "manifest": manifest})
            assert request(port, "GET", url, tokens["other_tenant"])[0] == 404
            assert request(port, "GET", url, tokens["ungranted"])[0] == 404
            assert request(port, "GET", url, **{"X-Tenant-ID": "local-finance", "X-Actor-ID": "reviewer"})[0] == 401
        settings["credentials"] = [
            entry for entry in settings["credentials"]
            if (entry["tenant_id"], entry["actor_id"]) != ("local-finance", "reviewer")
        ]
        settings_file.write_text(json.dumps(settings), encoding="utf-8")
        assert request(port, "GET", stable, tokens["reader"])[0] == 401
        assert request(port, "GET", pinned, tokens["reader"])[0] == 401


def test_approval_requires_the_reviewed_source_and_tenant(pilot):
    source, settings_file, _, _, raw, approvals, _, _ = pilot
    settings = read_settings(settings_file)
    spec = ApprovalSpec.model_validate(raw)
    reviewed = reviewed_digest(spec, encode_manifest(preview(spec, settings)))
    wrong_tenant = spec.model_copy(update={"tenant_id": "other"})
    with pytest.raises(ApprovalError, match="tenant"):
        preview(wrong_tenant, settings)
    changed_scope = spec.model_copy(update={"scope_label": "Different review scope"})
    with pytest.raises(ApprovalError, match="changed"):
        ApprovalStore(approvals).approve(changed_scope, settings, reviewed)
    source.write_text(source.read_text(encoding="utf-8").replace("128450.00", "132000.25"), encoding="utf-8")
    with pytest.raises(ApprovalError, match="changed"):
        ApprovalStore(approvals).approve(spec, settings, reviewed)


def test_approval_honors_stored_datahub_governance(pilot):
    _, settings_file, _, _, raw, _, _, _ = pilot
    with closing(backend_db.get_db_connection()) as connection, connection:
        connection.execute(
            "UPDATE datahub_datasets SET governance_policy_json = ? WHERE id = ?",
            (json.dumps({"required_fields": ["required_but_absent"]}), "ledger"),
        )
    with pytest.raises(AnalyticsError, match="governance"):
        preview(ApprovalSpec.model_validate(raw), read_settings(settings_file))
