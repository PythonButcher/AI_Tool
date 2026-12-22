"""Real session, staging and cross-service authorization checks."""

import json
from unittest.mock import patch

import requests
import pytest

from backend.analytics.query import execute_query
from backend.datastream_accounts import hub_request, provision_test_accounts, reset_admin_password
from backend.datastream_admin import ADMIN, audit_path, probe
from backend.datastream_desktop import prepare_accounts
from .support import ACCOUNTS, Client, DATA, PUBLISHING, REPORTS, release_report, tenant_api


SESSION = PUBLISHING + "/test-session"
PRODUCER = PUBLISHING + "/devstream-reports"
ACCOUNTS_API = ADMIN + "/accounts"
DEV = ACCOUNTS_API + "/dev"
LOGIN = {"X-Datastream-Test-Login": "1"}


def test_report_source_revision_ignores_only_inference_clock():
    selection = dict(dataset=[dict(id="x", amount=200), dict(id="y", amount=300)],
                     source=dict(kind="inline", id="sales", name="Selected"),
                     query=dict(mode="rows", columns=["amount"]))
    with patch("backend.services.semantic_model._iso_timestamp", return_value="2026-11-01T00:00:00+00:00"):
        before = execute_query(selection)
    after = execute_query(selection)
    assert before["metrics"] != after["metrics"]
    assert before["result_fingerprint"] == after["result_fingerprint"]
    selection["dataset"][0]["amount"] = 201
    assert before["result_fingerprint"] != execute_query(selection)["result_fingerprint"]
    selection["dataset"][0]["amount"] = 200
    selection["query"]["filters"] = [{"field": "id", "operator": "eq", "value": "x"}]
    assert before["result_fingerprint"] != execute_query(selection)["result_fingerprint"]


def test_legacy_profile_upgrade_once(tmp_path):
    path = tmp_path / "test-accounts.json"
    original = provision_test_accounts(path)
    legacy = json.loads(path.read_bytes())
    legacy["test_accounts"].pop("admin_provisioned")
    legacy["credentials"] = [{k: v for k, v in c.items() if k not in {"enabled", "session_version"}}
                             for c in legacy["credentials"] if c["actor_id"] != "admin"]
    legacy["datahub_tenants"] = {"example": "datastream-test"}
    path.write_text(json.dumps(legacy))
    prior = tmp_path / "test-account-passwords.txt"
    prior.write_text("original operator file")
    prepare_accounts(tmp_path)
    provisioned = path.read_bytes()
    config = json.loads(provisioned)
    assert config["credentials"][:-1] == legacy["credentials"]
    assert config["datahub_tenants"] == legacy["datahub_tenants"]
    assert prior.read_text() == "original operator file"
    recovery = path.with_suffix(".admin.txt")
    original["admin"] = recovery.read_text().strip().split(": ")[1]
    assert len(set(original.values())) == 3
    for name, password in original.items():
        reply = hub_request(path, dict(method="POST", headers={"Content-Type": "application/json", **LOGIN},
                                       body=json.dumps(dict(username=name, password=password))))
        assert reply["body"]["actor_id"] == name
        assert reply["body"]["can_admin"] == (name == "admin")
    prepare_accounts(tmp_path)
    assert path.read_bytes() == provisioned
    reset_admin_password(path)
    reset = path.with_suffix(".admin-reset.txt").read_text().strip().split(": ")[1]
    assert reset != original["admin"]
    for secret, status in [(reset, 200), (original["admin"], 401)]:
        result = hub_request(path, dict(method="POST", headers={"Content-Type": "application/json", **LOGIN},
                                        body=json.dumps(dict(username="admin", password=secret))))
        assert result["status"] == status
    config["credentials"][-1]["enabled"] = False
    for removed in (False, True):
        if removed:
            config["credentials"].pop()
        path.write_text(json.dumps(config))
        prepare_accounts(tmp_path)
        assert json.loads(path.read_bytes()) == config
        with pytest.raises(ValueError):
            reset_admin_password(path)


def test_access_lifecycle_and_suspension(tmp_path):
    with (tenant_api(tmp_path) as (url, passwords), Client(url, passwords, "admin") as admin,
          Client(url, passwords, "dev") as dev, Client(url, passwords, "user") as user, Client(url) as public):
        for client, status in [(public, 401), (dev, 403), (user, 403)]:
            for path in (ACCOUNTS_API, ADMIN + "/events", ADMIN + "/monitoring"):
                client.call("GET", path, status)
            client.call("POST", DEV, status, json={"enabled": False})
        admin.call("POST", DEV, 403, json={"enabled": False}, headers={"X-Datastream-CSRF": "wrong"})
        admin.call("POST", DEV, 400, json={"can_admin": True})
        admin.call("POST", ACCOUNTS_API + "/admin", 409, json={"enabled": False})
        admin.call("POST", ACCOUNTS_API + "/user", 403, json={"can_publish": True})
        accounts = admin.call("GET", ACCOUNTS_API).json()["accounts"]
        assert {a["actor"] for a in accounts if a["last_sign_in"]} == {"admin", "dev", "user"}
        for client, name in [(admin, "admin"), (dev, "dev")]:
            upload = client.upload("test.csv", b"id,amount\n1,45\n")
            dataset = client.save(upload["workspace"], name)["dataset_id"]
            assert client.reopen(dataset)["full_data"][0]["amount"] == 45
            client.call("GET", PRODUCER + "/datasets/" + dataset)
            client.call("GET", PUBLISHING + "/selections/devstream/" + dataset)
            receipt, _ = release_report(client, name)
            assert receipt["publisher_actor_id"] == name
            admin.call("GET", REPORTS + "/" + receipt["publication_id"], 404)
        admin.call("POST", DEV, json={"enabled": False})
        dev.call("GET", SESSION, 401)
        dev.call("GET", DATA + "/datasets", 401)
        dev.call("GET", REPORTS, 401)
        public.call("POST", SESSION, 401, headers=LOGIN, json={"username": "dev", "password": passwords["dev"]})
    with (tenant_api(tmp_path, restart=passwords) as (url, _), Client(url, passwords, "admin") as admin,
          Client(url) as denied):
        denied.call("POST", SESSION, 401, headers=LOGIN, json={"username": "dev", "password": passwords["dev"]})
        admin.call("POST", DEV, json={"enabled": True})
        with Client(url, passwords, "dev") as dev:
            admin.call("POST", DEV, json={"enabled": False})
            admin.call("POST", DEV, json={"enabled": True})
            dev.call("GET", SESSION, 401)
            dev.call("GET", DATA + "/datasets", 401)
        with Client(url, passwords, "dev") as dev:
            admin.call("POST", DEV, json={"can_publish": False})
            assert dev.call("GET", SESSION).json()["can_open_devstream"]
            assert dev.reopen(dataset)["row_count"] == 1
            dev.call("GET", PRODUCER + "/datasets/" + dataset, 403)
            dev.call("GET", PUBLISHING + "/selections/devstream/" + dataset, 403)
            for path in (REPORTS + "/review", REPORTS + "/releases", PRODUCER + "/review",
                         PRODUCER + "/reviews/a/release", PUBLISHING + "/selections/preview",
                         PUBLISHING + "/selections/approve"):
                dev.call("POST", path, 403)
            dev.call("POST", PUBLISHING + "/releases", 403, headers={"Idempotency-Key": "test"},
                     json={"approval_id": "draft", "view_actor_ids": ["user"]})
            dev.call("POST", REPORTS + "/" + receipt["publication_id"] + "/withdraw", 403,
                     json={"expected_current_version_id": receipt["version_id"]})
            admin.call("POST", DEV, json={"can_publish": True})
            release_report(dev, "Restored")
        security = admin.call("GET", ADMIN + "/events?security=1&account=dev&action=change_account").json()
        assert {e["change"] for e in security["events"] if e["actor"] == "admin"} >= {
            "enabled=true", "enabled=false", "can_publish=false", "can_publish=true"}
        admin.call("POST", SESSION, headers=LOGIN, json={"username": "dev", "password": passwords["dev"]})
        admin.call("GET", ACCOUNTS_API, 403)


def test_foreign_admin_cookie_even_with_matching_signer(tmp_path):
    with tenant_api(tmp_path / "north") as (url, passwords), Client(url, passwords, "admin") as first:
        cookie = next(iter(first.cookies)).value
        settings = json.loads((tmp_path / "north" / ACCOUNTS).read_bytes())
    from .support import provision
    south = tmp_path / "south"
    other = provision(south, "south")
    settings["test_accounts"]["tenant_id"] = "south"
    for item in settings["credentials"]:
        item["tenant_id"] = "south"
    (south / ACCOUNTS).write_text(json.dumps(settings))
    with tenant_api(south, restart=other) as (url, _), Client(url) as foreign:
        foreign.cookies.set("datastream_staging_" + url.rsplit(":", 1)[-1], cookie)
        foreign.call("GET", ADMIN + "/events", 401)
        foreign.call("POST", DEV, 401, json={"enabled": False})


def test_traces_health_and_redaction(tmp_path, caplog):
    markers = ["row_marker_3c71", "report_marker_3c71", "prompt_marker_3c71", "credential_marker_3c71"]
    with (tenant_api(tmp_path) as (url, passwords), Client(url, passwords, "admin") as admin,
          Client(url, passwords, "dev") as dev, Client(url) as public):
        errors = [
            public.call("POST", SESSION, 401, headers=LOGIN, json={"username": "dev", "password": markers[3].ljust(43, "x")}),
            dev.call("POST", "/api/decision/chat/turns", 404, json={"user_message": markers[2]}),
            dev.call("POST", "/api/upload", 400, files={"file": ("bad.xlsx", markers[0])}),
        ]
        upload = dev.upload("source.csv", f"id,amount,note\n1,10,{markers[0]}\n".encode())
        dataset = dev.save(upload["workspace"], "Synthetic")["dataset_id"]
        command = {"source": {"kind": "datahub", "dataset_id": dataset}, "title": markers[1],
                   "scope_label": "All", "as_of": "2026-11-30", "format": "excel",
                   "columns": [{"field": "amount", "id": "value", "type": "integer", "label": "Amount"}],
                   "publication_id": "a" * 32, "expected_current_version_id": "b" * 32}
        prepared = dev.call("POST", PRODUCER + "/review", files={"command": (None, json.dumps(command))}).json()
        failure = dev.call("POST", PRODUCER + "/reviews/" + prepared["review_id"] + "/release", 404,
                           json={"confirm_snapshot": False})
        trace = failure.headers["X-Request-ID"]
        events = admin.call("GET", ADMIN + "/events?request_id=" + trace).json()["events"]
        assert {e["service"] for e in events} == {"publishing", "devstream"}
        assert all(e["status"] == 404 and e["code"] == "release_not_found" for e in events)
        print("Redacted failure", trace, [(e["service"], e["action"], e["code"], e["duration_ms"]) for e in events])
        site = tmp_path / "no-site"
        site.mkdir()
        health = lambda: admin.call("GET", ADMIN + "/monitoring").json()["services"]
        assert health()[0]["state"] == "unavailable"
        (site / "index.html").write_text("synthetic")
        assert [item["state"] for item in health()] == ["healthy"] * 3
        assert probe("publishing", None) == "unconfigured"
        with patch.object(requests.Session, "get") as get:
            get.return_value.status_code = 200
            get.return_value.json.return_value = {"service": "hub"}
            get.return_value.headers = {"X-Checked-At": "1"}
            assert probe("hub", 1) == "stale"
        query = ADMIN + "/events?q=upload&result=failed&service=devstream&account=dev&since=2020-01-01"
        assert admin.call("GET", query).json()["events"][0]["code"] == "invalid_upload"
        security = admin.call("GET", ADMIN + "/events?security=1")
        assert "invalid_test_credentials" in security.text
        logs = admin.call("GET", ADMIN + "/events")
        assert "dependency_unavailable" in logs.text
        responses = [*errors, failure, logs, security, admin.call("GET", ACCOUNTS_API), admin.call("GET", ADMIN + "/monitoring")]
        recorded = audit_path(tmp_path / ACCOUNTS).read_bytes() + caplog.text.encode() + b"".join(r.content for r in responses)
        for marker in [*markers, *passwords.values(), dev.headers["X-Datastream-CSRF"]]:
            assert marker.encode() not in recorded


def test_expiry_retention_and_event_pages(tmp_path):
    with (tenant_api(tmp_path) as (url, passwords), Client(url, passwords, "admin") as admin,
          patch("backend.datastream_admin.RETENTION", 8), patch("backend.datastream_admin.PAGE_SIZE", 3)):
        for _ in range(10):
            admin.call("GET", ACCOUNTS_API)
        page = admin.call("GET", ADMIN + "/events?limit=99999").json()
        assert len(page["events"]) == 3
        older = admin.call("GET", ADMIN + "/events?before=" + str(page["before"])).json()
        assert len(older["events"]) == 3
        assert max(item["id"] for item in older["events"]) < page["before"]
        with patch("backend.datastream_admin.PAGE_SIZE", 40):
            assert len(admin.call("GET", ADMIN + "/events").json()["events"]) == 8
        expires = admin.call("GET", SESSION).json()["expires_at"]
        with patch("publishing_portal.backend.test_accounts.time", return_value=expires + 1):
            admin.call("GET", ACCOUNTS_API, 401)
            admin.call("POST", DEV, 401, json={"enabled": False})
