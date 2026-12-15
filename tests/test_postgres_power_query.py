"""End-to-end disposable PostgreSQL integration tests for multi-table Power Query."""

from contextlib import closing
import os
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg import sql
import pytest

from backend.db import backend_db
from backend.repositories.source_workspace_repository import get_source_private_locator
from backend.routes.analytics import analytics_bp
from backend.services import business_objects, postgres_workspace, semantic_model, workspace_context
from tests.primary_table_inference.power_query_support import (
    activate_declared_links,
    capture_public_state,
    import_court,
    refine_preview,
    refine_working,
    snapshot_files,
    source_by_name,
)
from tests.test_postgres_workspace import app_client


@pytest.fixture(scope="module")
def pq_pg():
    port = os.environ.get("AI_TOOL_DISPOSABLE_PG_PORT")
    if not port:
        pytest.fail("Set AI_TOOL_DISPOSABLE_PG_PORT to a disposable local cluster with a pgfixture role.")
    admin = {"host": "127.0.0.1", "port": int(port), "user": "pgfixture", "dbname": "postgres", "sslmode": "disable"}
    name = f"pq_multi_{uuid4().hex}"
    ident = sql.Identifier(name)
    with psycopg.connect(**admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(ident))
        try:
            settings = {**admin, "dbname": name}
            with psycopg.connect(**settings) as fixture:
                fixture.execute(
                    """
                    CREATE SCHEMA court;
                    CREATE TABLE court.case_status (status_id integer PRIMARY KEY, label text);
                    CREATE TABLE court.cases (
                        case_id integer PRIMARY KEY,
                        status_id integer REFERENCES court.case_status,
                        opened_at date,
                        caption text
                    );
                    CREATE TABLE court.payments (
                        payment_id integer PRIMARY KEY,
                        case_id integer REFERENCES court.cases,
                        amount integer,
                        paid_at date,
                        note text
                    );
                    INSERT INTO court.case_status SELECT i, 'Status ' || i FROM generate_series(1, 20) i;
                    INSERT INTO court.cases VALUES
                        (1, 1, '2026-01-01', 'A'),
                        (2, 2, '2026-01-02', 'B'),
                        (3, 1, '2026-01-03', 'C'),
                        (4, null, '2026-01-04', 'D');
                    INSERT INTO court.payments VALUES
                        (1, 1, 10, '2026-01-06', '  wire  '),
                        (2, 1, 20, '2026-01-07', '  card  '),
                        (3, 2, 35, '2026-01-08', '  ach   '),
                        (4, 4, 5, '2026-01-09', '  cash  '),
                        (5, null, 7, '2026-01-10', '  check ');
                    """
                )
            yield settings
        finally:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(ident))


@pytest.fixture
def pq_client(tmp_path, monkeypatch):
    monkeypatch.setattr(backend_db, "DB_PATH", str(tmp_path / "catalog.sqlite"))
    monkeypatch.setattr(backend_db, "_SCHEMA_READY", False)
    monkeypatch.setattr(workspace_context, "MANAGED_UPLOAD_ROOT", tmp_path / "snapshots")
    for setter in ("set_uploaded_df", "set_semantic_model", "set_governance_state"):
        monkeypatch.setattr(postgres_workspace, setter, lambda *args: None)
    client = app_client(tmp_path)
    if "analytics" not in client.application.blueprints:
        client.application.register_blueprint(analytics_bp)
    return client


def test_capabilities_parity_across_import_reopen_datahub_and_unavailable_member(pq_client, pq_pg):
    imported = import_court(pq_client, pq_pg, name="Parity Court")
    workspace_id = imported["workspace"]["workspace_id"]
    reopened_pg = pq_client.post(f"/api/postgres/workspaces/{workspace_id}/open")
    assert reopened_pg.status_code == 200, reopened_pg.json
    ws_read = pq_client.get(f"/api/data-workspaces/{workspace_id}")
    assert ws_read.status_code == 200, ws_read.json

    assert imported["capabilities"] == reopened_pg.json["capabilities"]
    assert imported["capabilities"] == ws_read.json["capabilities"]
    assert imported["capabilities"]["refine"] is True
    assert imported["capabilities"]["refine_mode"] == "multi_table"
    assert imported["capabilities"]["save_kind"] == "model"

    saved = pq_client.post(
        "/api/datahub/saved-datasets",
        json={
            "request_id": "save-parity-model",
            "name": "Parity Model",
            "kind": "current",
            "workspace_id": workspace_id,
            "workspace_version": imported["workspace"]["version"],
            "source_id": imported["workspace"]["primary_source_id"],
        },
    )
    assert saved.status_code == 201, saved.json
    reopened_hub = pq_client.post(f"/api/datahub/datasets/{saved.json['dataset']['dataset_id']}/open", json={})
    assert reopened_hub.status_code == 200, reopened_hub.json
    assert reopened_hub.json["capabilities"] == imported["capabilities"]

    # Deleting one member's snapshot marks that member unavailable with a concrete reason while keeping others eligible.
    payments_id = source_by_name(imported, "court.payments")["source_id"]
    Path(get_source_private_locator(payments_id)["path"]).unlink()
    degraded = pq_client.get(f"/api/data-workspaces/{workspace_id}").json["capabilities"]
    payments_cap = next(item for item in degraded["refine_members"] if item["source_id"] == payments_id)
    assert payments_cap["eligible"] is False
    assert payments_cap["unavailable_code"] == "source_unavailable"
    assert payments_cap["unavailable_reason"]
    cases_cap = next(item for item in degraded["refine_members"] if item["qualified_name"] == "court.cases")
    assert cases_cap["eligible"] is True
    assert degraded["refine"] is True


def test_primary_table_edit_preserves_layout_business_object_and_matches_sql(pq_client, pq_pg, tmp_path):
    imported = import_court(pq_client, pq_pg, name="Primary Edit Court")
    activate_declared_links(pq_client, imported)
    ws = pq_client.get(f"/api/data-workspaces/{imported['workspace']['workspace_id']}").json["workspace"]
    cases_id = imported["source"]["source_id"]
    payments_id = source_by_name(imported, "court.payments")["source_id"]
    status_id = source_by_name(imported, "court.case_status")["source_id"]

    # Persist custom canvas coordinates and a linked Business Object before refining the primary table.
    moved = pq_client.patch(
        f"/api/data-workspaces/{ws['workspace_id']}/sources/{payments_id}/position",
        json={"version": ws["version"], "position": {"x": 340, "y": 120}},
    )
    assert moved.status_code == 200, moved.json
    ws = moved.json["workspace"]
    rels = pq_client.get(f"/api/data-workspaces/{ws['workspace_id']}/relationships").json["relationships"]
    cases_status_rel = next(r["relationship_id"] for r in rels if status_id in (r["left_source_id"], r["right_source_id"]))
    bo = business_objects.create_business_object(
        ws["workspace_id"],
        {
            "display_name": "Court Case",
            "source_id": cases_id,
            "record_key_field": "case_id",
            "display_field": "caption",
            "relationship_ids": [cases_status_rel],
        },
    )

    # Empty steps are refused on apply while allowed on preview.
    empty_apply = refine_working(pq_client, ws, cases_id, [], "empty-apply-rejected")
    assert empty_apply.status_code == 400
    assert empty_apply.json["error"]["code"] == "invalid_refine_request"

    # Valid primary table edit (lowercase caption) remaps primary_source_id, relationships, and Business Object.
    steps = [{"type": "change_case", "params": {"columns": ["caption"], "case": "lower"}}]
    applied_res = refine_working(pq_client, ws, cases_id, steps, "apply-primary-lower")
    assert applied_res.status_code == 200, applied_res.json
    applied = applied_res.json
    new_ws = applied["workspace"]
    assert new_ws["primary_source_id"] == applied["prepared_source_id"]
    assert new_ws["primary_source_id"] != cases_id
    assert len(snapshot_files(tmp_path)) == 4
    payments_member = next(m for m in new_ws["sources"] if m["alias"] == "payments")
    assert payments_member["position"] == {"x": 340, "y": 120}
    assert payments_member["source_id"] == payments_id
    remapped_bos = business_objects.list_business_objects(new_ws["workspace_id"])
    assert len(remapped_bos) == 1
    assert remapped_bos[0]["object_id"] == applied["identity_map"]["object_ids"][bo["object_id"]]
    assert remapped_bos[0]["source_id"] == new_ws["primary_source_id"]
    assert remapped_bos[0]["relationship_ids"] == [applied["identity_map"]["relationship_ids"][cases_status_rel]]
    assert remapped_bos[0]["configuration_error"] is None

    # Compare grouped payment totals by transformed cases.caption with direct SQL.
    with psycopg.connect(**pq_pg) as conn:
        expected = {
            cap: int(total)
            for cap, total in conn.execute(
                """
                SELECT COALESCE(LOWER(c.caption), '<Missing case>'), SUM(p.amount)::int
                FROM court.payments p
                LEFT JOIN court.cases c ON c.case_id = p.case_id
                GROUP BY 1
                """
            ).fetchall()
        }
    analytics_res = pq_client.post(
        "/api/analytics/query",
        json={
            "source": {"kind": "workspace", "analysis_context": applied["analysis_context"]},
            "query": {
                "group_by": [{"field": "cases.caption"}],
                "measures": [{"id": "paid_total", "field": "payments.amount", "aggregation": "sum"}],
            },
        },
    )
    assert analytics_res.status_code == 200, analytics_res.json
    observed = {
        (row["cases.caption"] or "<Missing case>"): int(row["paid_total"])
        for row in analytics_res.json["rows"]
    }
    assert observed == expected

    # Dropping caption (display_field of Court Case BO) is blocked with refine_business_object_conflict.
    drop_bo_field = [{"type": "remove_columns", "params": {"columns": ["caption"]}}]
    bo_conflict = refine_working(pq_client, new_ws, new_ws["primary_source_id"], drop_bo_field, "break-bo-display")
    assert bo_conflict.status_code == 409, bo_conflict.json
    assert bo_conflict.json["error"]["code"] == "refine_business_object_conflict"
    assert remapped_bos[0]["object_id"] in bo_conflict.json["error"]["object_ids"]


def test_saved_metric_and_rename_join_key_conflicts_block_apply(pq_client, pq_pg, tmp_path):
    imported = import_court(pq_client, pq_pg, name="Conflict Guards")
    activate_declared_links(pq_client, imported)
    ws = pq_client.get(f"/api/data-workspaces/{imported['workspace']['workspace_id']}").json["workspace"]
    payments = source_by_name(imported, "court.payments")
    status = source_by_name(imported, "court.case_status")
    rels = pq_client.get(f"/api/data-workspaces/{ws['workspace_id']}/relationships").json["relationships"]
    status_rel_id = next(r["relationship_id"] for r in rels if status["source_id"] in (r["left_source_id"], r["right_source_id"]))

    # Register a user-defined metric on court.payments referencing 'amount'.
    updated_model = semantic_model.create_user_defined_metric(
        payments["semantic_model"],
        {"name": "Net Collected", "field": "amount", "aggregation": "sum"},
    )
    put_res = pq_client.put(
        f"/api/datahub/{payments['source_id']}/semantic-model",
        json={"semantic_model": updated_model},
    )
    assert put_res.status_code == 200, put_res.json

    snaps_before = snapshot_files(tmp_path)
    drop_amount = [{"type": "remove_columns", "params": {"columns": ["amount"]}}]
    metric_preview = refine_preview(pq_client, ws, payments["source_id"], drop_amount)
    assert metric_preview.status_code == 200, metric_preview.json
    assert metric_preview.json["dependency_impact"]["blocking"] is True
    assert metric_preview.json["dependency_impact"]["metrics"][0]["name"] == "Net Collected"

    metric_apply = refine_working(pq_client, ws, payments["source_id"], drop_amount, "break-user-metric")
    assert metric_apply.status_code == 409, metric_apply.json
    assert metric_apply.json["error"]["code"] == "refine_metric_conflict"
    assert metric_apply.json["error"]["metric_ids"] == ["metric_net_collected"]
    assert snapshot_files(tmp_path) == snaps_before

    # Renaming an active join key on court.case_status blocks apply naming the relationship.
    rename_key = [{"type": "rename_columns", "params": {"mappings": {"status_id": "stat_id"}}}]
    rename_apply = refine_working(pq_client, ws, status["source_id"], rename_key, "rename-status-key")
    assert rename_apply.status_code == 409, rename_apply.json
    assert rename_apply.json["error"]["code"] == "refine_relationship_conflict"
    assert status_rel_id in rename_apply.json["error"]["relationship_ids"]
    assert snapshot_files(tmp_path) == snaps_before


def test_atomic_rollback_retry_replay_drift_and_full_acceptance_scenario(pq_client, pq_pg, tmp_path, monkeypatch):
    imported = import_court(pq_client, pq_pg, name="Acceptance Court")
    activate_declared_links(pq_client, imported)
    orig_ws_id = imported["workspace"]["workspace_id"]
    orig_ws = pq_client.get(f"/api/data-workspaces/{orig_ws_id}").json["workspace"]
    cases_id = imported["source"]["source_id"]
    payments = source_by_name(imported, "court.payments")
    payments_id = payments["source_id"]

    # Text cleanup + derived field on court.payments.
    steps = [
        {"type": "trim_whitespace", "params": {"columns": ["note"]}},
        {"type": "change_case", "params": {"columns": ["note"], "case": "upper"}},
        {"type": "extract_date_component", "params": {"column": "paid_at", "component": "year", "new_column": "paid_year"}},
    ]
    preview = refine_preview(pq_client, orig_ws, payments_id, steps)
    assert preview.status_code == 200, preview.json
    fingerprint = preview.json["source_fingerprint"]

    # Drifted source_fingerprint is refused cleanly.
    drifted = refine_working(
        pq_client, orig_ws, payments_id, steps, "drifted-fp", source_fingerprint="sha256:0000"
    )
    assert drifted.status_code == 409
    assert drifted.json["error"]["code"] == "saved_dataset_dependency_changed"

    # Simulated write failure on workspace_refine_operations rolls back ALL DB rows and deletes the derived snapshot file.
    before_fail = capture_public_state(pq_client, tmp_path, orig_ws_id, cases_id)
    with closing(backend_db.get_db_connection()) as conn, conn:
        conn.execute(
            """
            CREATE TRIGGER fail_refine_receipt AFTER INSERT ON workspace_refine_operations
            BEGIN SELECT RAISE(FAIL, 'simulated commit failure'); END
            """
        )
    failed = refine_working(
        pq_client, orig_ws, payments_id, steps, "accept-payments-v1", source_fingerprint=fingerprint
    )
    assert failed.status_code == 500, failed.json
    assert capture_public_state(pq_client, tmp_path, orig_ws_id, cases_id) == before_fail
    with closing(backend_db.get_db_connection()) as conn, conn:
        assert conn.execute("SELECT COUNT(*) FROM workspace_refine_operations").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM saved_dataset_derivations").fetchone()[0] == 0
        conn.execute("DROP TRIGGER fail_refine_receipt")

    # Retrying with the exact same request_id now succeeds cleanly.
    applied_res = refine_working(
        pq_client, orig_ws, payments_id, steps, "accept-payments-v1", source_fingerprint=fingerprint
    )
    assert applied_res.status_code == 200, applied_res.json
    applied = applied_res.json
    assert applied["replayed"] is False
    assert applied["workspace"]["primary_source_id"] == cases_id
    assert applied["prepared_source_id"] != payments_id
    assert len(snapshot_files(tmp_path)) == 4
    # Working copy does not leak into Connect Database picker or Data Hub catalog.
    assert [w["workspace_id"] for w in pq_client.get("/api/postgres/workspaces").json["workspaces"]] == [orig_ws_id]
    assert pq_client.get("/api/datahub/datasets").json == {"datasets": []}

    # Exact replay resolves to the exact same working copy and metadata.
    replayed_res = refine_working(
        pq_client, orig_ws, payments_id, steps, "accept-payments-v1", source_fingerprint=fingerprint
    )
    assert replayed_res.status_code == 200, replayed_res.json
    assert replayed_res.json["replayed"] is True
    assert replayed_res.json["workspace"] == applied["workspace"]
    assert replayed_res.json["prepared_source_id"] == applied["prepared_source_id"]
    assert replayed_res.json["identity_map"] == applied["identity_map"]
    assert len(snapshot_files(tmp_path)) == 4

    # Conflicting request_id reuse is refused.
    reuse = refine_working(
        pq_client,
        orig_ws,
        payments_id,
        [{"type": "trim_whitespace", "params": {"columns": ["note"]}}],
        "accept-payments-v1",
        source_fingerprint=fingerprint,
    )
    assert reuse.status_code == 409
    assert reuse.json["error"]["code"] == "save_request_reused"

    # Original PostgreSQL model still opens cleanly.
    orig_reopen = pq_client.post(f"/api/postgres/workspaces/{orig_ws_id}/open")
    assert orig_reopen.status_code == 200, orig_reopen.json
    assert orig_reopen.json["workspace"]["primary_source_id"] == cases_id

    # Save and reopen the prepared working copy offline from PostgreSQL.
    working_ws = applied["workspace"]
    saved_res = pq_client.post(
        "/api/datahub/saved-datasets",
        json={
            "request_id": "save-accepted-court",
            "name": "Prepared Court Payments",
            "kind": "current",
            "workspace_id": working_ws["workspace_id"],
            "workspace_version": working_ws["version"],
            "source_id": working_ws["primary_source_id"],
        },
    )
    assert saved_res.status_code == 201, saved_res.json
    saved = saved_res.json["dataset"]
    assert saved["kind"] == "model"
    assert saved["primary_source_id"] == cases_id
    assert saved["lineage"]["prepared_sources"][0]["derived_source_id"] == applied["prepared_source_id"]
    assert saved["lineage"]["prepared_sources"][0]["parent_source_id"] == payments_id
    assert saved["lineage"]["prepared_sources"][0]["recipe"] == steps

    with psycopg.connect(**pq_pg) as conn:
        expected_by_note = {
            note: int(total)
            for note, total in conn.execute(
                """
                SELECT UPPER(BTRIM(p.note)), SUM(p.amount)::int
                FROM court.payments p
                LEFT JOIN court.cases c ON c.case_id = p.case_id
                LEFT JOIN court.case_status s ON s.status_id = c.status_id
                GROUP BY 1
                """
            ).fetchall()
        }

    monkeypatch.setattr(psycopg, "connect", lambda *a, **kw: pytest.fail("Unexpected PostgreSQL connection"))
    reopened_res = pq_client.post(f"/api/datahub/datasets/{saved['dataset_id']}/open", json={})
    assert reopened_res.status_code == 200, reopened_res.json
    reopened = reopened_res.json
    assert reopened["workspace"]["primary_source_id"] == cases_id
    assert reopened["capabilities"]["refine"] is True
    assert len(reopened["sources"]) == 3

    grouped = pq_client.post(
        "/api/analytics/query",
        json={
            "source": {"kind": "workspace", "analysis_context": reopened["analysis_context"]},
            "query": {
                "group_by": [{"field": "payments.note"}],
                "measures": [{"id": "paid_total", "field": "payments.amount", "aggregation": "sum"}],
            },
        },
    )
    assert grouped.status_code == 200, grouped.json
    assert {row["payments.note"]: int(row["paid_total"]) for row in grouped.json["rows"]} == expected_by_note

    # A second recipe on the reopened model dropping an active join key is refused with the affected relationship named.
    reopened_payments_id = next(m["source_id"] for m in reopened["workspace"]["sources"] if m["alias"] == "payments")
    reopened_rels = pq_client.get(f"/api/data-workspaces/{reopened['workspace']['workspace_id']}/relationships").json["relationships"]
    payments_rel_id = next(
        r["relationship_id"] for r in reopened_rels if reopened_payments_id in (r["left_source_id"], r["right_source_id"])
    )
    second_fail = refine_working(
        pq_client,
        reopened["workspace"],
        reopened_payments_id,
        [{"type": "remove_columns", "params": {"columns": ["case_id"]}}],
        "second-recipe-break-key",
    )
    assert second_fail.status_code == 409, second_fail.json
    assert second_fail.json["error"]["code"] == "refine_relationship_conflict"
    assert payments_rel_id in second_fail.json["error"]["relationship_ids"]

    # The reopened working model remains completely usable after the refused second recipe.
    still_works = pq_client.post(
        "/api/analytics/query",
        json={
            "source": {"kind": "workspace", "analysis_context": reopened["analysis_context"]},
            "query": {"measures": [{"id": "paid_total", "field": "payments.amount", "aggregation": "sum"}]},
        },
    )
    assert still_works.status_code == 200, still_works.json
    assert still_works.json["summary"] == {"paid_total": 77}
