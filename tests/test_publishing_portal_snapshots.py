from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from pathlib import Path
import sqlite3
from threading import Barrier

import pytest

from publishing_portal.backend.api import create_app
from publishing_portal.backend.snapshots import Principal


API = "/api/publishing/v1"
IDENTITIES = {
    token: Principal(tenant_id=tenant, actor_id=actor, can_publish=can_publish)
    for token, tenant, actor, can_publish in [
        ("publisher", "acme", "analyst", True),
        ("different-publisher", "acme", "different-analyst", True),
        ("reader", "acme", "finance", False),
        ("retained", "acme", "reviewer", False),
        ("new-reader", "acme", "operations", False),
        ("foreign-reader", "other", "finance", False),
        ("foreign-publisher", "other", "analyst", True),
    ]
}


def approval(approval_id, amount="128450.00"):
    return {
        "approval_id": approval_id,
        "tenant_id": "acme",
        "publisher_actor_id": "analyst",
        "manifest": {
            "schema_version": 1,
            "asset_type": "table",
            "delivery_mode": "snapshot",
            "title": "June spend",
            "as_of": "2026-06-30",
            "scope_label": "Approved June finance records",
            "source": {"kind": "datahub", "id": "monthly-spend", "fingerprint": "a" * 64},
            "columns": [
                {"id": "code", "label": "Account", "type": "text"},
                {"id": "amount", "label": "Actual", "type": "decimal"},
                {"id": "date", "label": "Booked", "type": "date"},
                {"id": "count", "label": "Entries", "type": "integer"},
                {"id": "reviewed", "label": "Reviewed", "type": "boolean"},
            ],
            "rows": [
                ["00047", amount, "2026-06-30", 2, True],
                ["=1+1", None, None, 0, False],
            ],
        },
    }


def auth(token="publisher"):
    return {"Authorization": f"Bearer {token}"}


def release(client, key="release-1", token="publisher", **changes):
    payload = {"approval_id": "approved-1", "view_actor_ids": ["finance", "reviewer"], **changes}
    return client.post(f"{API}/releases", json=payload, headers={**auth(token), "Idempotency-Key": key})


def reader_urls(result):
    stable = f"{API}/publications/{result['publication_id']}"
    return stable, f"{stable}/versions/{result['version_id']}"


def update_command(result):
    return {
        "publication_id": result["publication_id"],
        "expected_current_version_id": result["version_id"],
        "approval_id": "approved-2",
    }


@pytest.fixture
def portal(tmp_path):
    database = tmp_path / "portal.sqlite3"
    approvals = {
        "approved-1": approval("approved-1"),
        "approved-2": approval("approved-2", "132000.25"),
    }
    calls = []

    def load(principal, approval_id):
        calls.append((principal, approval_id))
        return deepcopy(approvals.get(approval_id))

    def app(loader=load, resolver=None):
        return create_app(
            database_path=database,
            resolve_identity=resolver or (lambda request: IDENTITIES.get(request.headers.get("Authorization", "").removeprefix("Bearer "))),
            load_approved_table=loader,
        )

    return database, app, approvals, calls


def test_typed_release_survives_app_restart_and_uses_server_approval(portal):
    _, app, approvals, calls = portal
    response = release(app().test_client())
    assert response.status_code == 201
    result = response.json
    assert result["schema_version"] == 1
    assert result["publisher_actor_id"] == "analyst"
    assert result["released_at"].endswith("+00:00")
    assert "manifest" not in result
    assert calls == [(IDENTITIES["publisher"], "approved-1")]

    client = app().test_client()
    for url in reader_urls(result):
        resolved = client.get(url, headers=auth("reader"))
        assert resolved.status_code == 200
        assert resolved.headers["Cache-Control"] == "private, no-store"
        assert resolved.json == {**result, "manifest": approvals["approved-1"]["manifest"]}
    assert len(calls) == 1


def test_library_lists_only_current_releases_granted_to_this_reader(portal):
    _, app, _, _ = portal
    client = app().test_client()
    published = release(client).json
    library = f"{API}/publications"
    assert client.get(library).status_code == 401
    for token in ("publisher", "foreign-reader", "new-reader"):
        assert client.get(library, headers=auth(token)).json == {"publications": []}
    item, = client.get(library, headers=auth("reader")).json["publications"]
    assert item == {**published, "title": "June spend", "scope_label": "Approved June finance records", "as_of": "2026-06-30"}

    updated = release(client, key="new-audience", view_actor_ids=["operations"], **update_command(published))
    assert updated.status_code == 201
    assert client.get(library, headers=auth("reader")).json == {"publications": []}
    item, = client.get(library, headers=auth("new-reader")).json["publications"]
    assert item["version_id"] == updated.json["version_id"]


def test_reader_and_publisher_authorization_fail_closed(portal):
    _, app, approvals, calls = portal
    client = app().test_client()
    result = release(client).json
    for url in reader_urls(result):
        spoofed = {"X-Actor-ID": "finance", "X-Tenant-ID": "acme"}
        assert client.get(url, headers=spoofed).status_code == 401
        for token in ("foreign-reader", "publisher", "new-reader"):
            denied = client.get(url, headers={**auth(token), **spoofed})
            assert denied.status_code == 404
            assert denied.json["code"] == "release_not_found"
    assert client.get(f"{API}/publications/missing", headers=auth("reader")).status_code == 404
    assert client.get("/static/portal.sqlite3", headers=auth("reader")).status_code == 404
    assert release(client, token="reader").status_code == 403
    for token in ("foreign-publisher", "different-publisher"):
        assert release(client, key="update", token=token, **update_command(result)).status_code == 404
    assert len(calls) == 1
    # The fixture returns the same approval to all callers. Portal still checks its binding.
    assert release(client, token="foreign-publisher").json["code"] == "approval_not_found"
    assert release(client, token="different-publisher").json["code"] == "approval_not_found"
    approvals["approved-1"]["approval_id"] = "another-approval"
    assert release(client, key="wrong-binding").json["code"] == "approval_not_found"


def test_replay_and_stable_and_pinned_release_policy(portal):
    _, app, approvals, calls = portal
    client = app().test_client()
    v1 = release(client).json
    stable, pinned = reader_urls(v1)
    command = update_command(v1)
    moved = release(client, key="update", view_actor_ids=["reviewer", "operations"], **command)
    assert moved.status_code == 201
    v2 = moved.json
    assert v2["publication_id"] == v1["publication_id"]
    assert v2["version_id"] != v1["version_id"]
    assert client.get(stable, headers=auth("retained")).json == {**v2, "manifest": approvals["approved-2"]["manifest"]}
    assert client.get(pinned, headers=auth("retained")).json == {**v1, "manifest": approvals["approved-1"]["manifest"]}
    assert client.get(stable, headers=auth("new-reader")).status_code == 200
    assert client.get(pinned, headers=auth("new-reader")).status_code == 404
    assert client.get(stable, headers=auth("reader")).status_code == 404
    assert client.get(pinned, headers=auth("reader")).status_code == 404
    another_publication = release(client, key="another").json["publication_id"]
    mismatched = f"{API}/publications/{another_publication}/versions/{v2['version_id']}"
    assert client.get(mismatched, headers=auth("retained")).status_code == 404

    calls_before = len(calls)
    approvals.clear()
    client = app().test_client()
    assert release(client, view_actor_ids=["reviewer", "finance"]).json == v1
    assert release(client, key="update", view_actor_ids=["operations", "reviewer"], **command).json == v2
    assert release(client, key="update", **command).json["code"] == "idempotency_conflict"
    assert release(client, key="stale", **command).json["code"] == "version_conflict"
    assert len(calls) == calls_before


def test_failure_after_content_write_preserves_current_and_allows_retry(portal):
    database, app, _, _ = portal
    client = app().test_client()
    v1 = release(client).json
    stable, pinned = reader_urls(v1)
    with closing(sqlite3.connect(database)) as db, db:
        db.execute(
            """CREATE TRIGGER fail_promotion BEFORE UPDATE OF current_version_id ON publications
               BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END"""
        )
    failed = release(client, key="update", **update_command(v1))
    assert failed.status_code == 503
    assert failed.json["code"] == "storage_unavailable"
    with closing(sqlite3.connect(database)) as db, db:
        for table in ("publications", "releases", "snapshot_content", "release_requests"):
            assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (1,)
        assert db.execute("SELECT COUNT(*) FROM view_grants").fetchone() == (2,)
        db.execute("DROP TRIGGER fail_promotion")
    client = app().test_client()
    assert client.get(stable, headers=auth("reader")).json["version_id"] == v1["version_id"]
    assert client.get(pinned, headers=auth("reader")).json["version_id"] == v1["version_id"]
    retried = release(client, key="update", **update_command(v1))
    assert retried.status_code == 201
    assert client.get(stable, headers=auth("reader")).json["version_id"] == retried.json["version_id"]


@pytest.mark.parametrize("same_key", [True, False])
def test_concurrent_release_commands_recheck_pointer_and_key(portal, same_key):
    _, app, approvals, _ = portal
    v1 = release(app().test_client()).json
    barrier = Barrier(2, timeout=10)

    def concurrent_load(_principal, approval_id):
        barrier.wait()
        return approvals[approval_id]

    racing_app = app(loader=concurrent_load)

    def attempt(key):
        return release(racing_app.test_client(), key=key, **update_command(v1))

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(attempt, ["update", "update" if same_key else "other-update"])
    if same_key:
        assert first.status_code == second.status_code == 201
        assert first.json == second.json
    else:
        assert sorted([first.status_code, second.status_code]) == [201, 409]
        conflict = first if first.status_code == 409 else second
        assert conflict.json["code"] == "version_conflict"


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("schema_version", True),
        ("as_of", "2026-02-30"),
        ("rows", [["00047", 128450.00, "2026-06-30", 2, True]]),
        ("rows", [["00047", "128450.00", "2026-06-30", True, True]]),
        ("rows", [["00047", "128450.00", "2026-06-30", 2, True, "hidden"]]),
        ("query", "select * from source"),
    ],
)
def test_invalid_adapter_manifest_is_rejected(portal, field, value):
    _, app, approvals, _ = portal
    approvals["approved-1"]["manifest"][field] = value
    response = release(app().test_client())
    assert response.status_code == 422
    assert response.json["code"] == "invalid_snapshot"


def test_bad_requests_and_limits_do_not_bypass_the_adapter(portal):
    _, app, approvals, calls = portal
    client = app().test_client()
    for extra in [{"tenant_id": "acme"}, {"actor_id": "analyst"}, {"rows": []}, {"expected_current_version_id": "a" * 32}]:
        assert release(client, **extra).status_code == 400
    assert release(client, key="invalid key").status_code == 400
    assert client.post(f"{API}/releases", json={}, headers=auth()).status_code == 400
    assert client.post(f"{API}/releases", json={"large": "x" * 16384}, headers=auth()).status_code == 413
    assert calls == []
    assert release(client, approval_id="unapproved").json["code"] == "approval_not_found"

    approvals["approved-1"]["manifest"]["rows"] = [["a" * 4096, "1.00", None, 1, True]] * 1024
    assert release(client).json["code"] == "snapshot_too_large"


def test_unavailable_dependencies_fail_closed(portal):
    _, app, _, _ = portal

    def unavailable(*_args):
        raise RuntimeError("private dependency detail")

    assert release(app(resolver=unavailable).test_client()).json["code"] == "identity_unavailable"
    assert release(app(loader=unavailable).test_client()).json["code"] == "approval_unavailable"
    with pytest.raises(ValueError, match="outside the Portal"):
        create_app(
            database_path=Path("publishing_portal/private.sqlite3").resolve(),
            resolve_identity=lambda _: None,
            load_approved_table=lambda *_: None,
        )
