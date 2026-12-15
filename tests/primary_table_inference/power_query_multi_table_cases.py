"""Multi-table Power Query preview, apply, dependency validation, and direct-SQL cases."""

import psycopg
import pytest

from backend.services.relationship_execution import (
    execute_analysis_context,
    resolve_active_model_analysis_context,
)

from .power_query_support import (
    activate_declared_links,
    capture_public_state,
    import_court,
    refine_preview,
    refine_working,
    snapshot_files,
    source_by_name,
)
from .test_postgres_import import import_model, table


CASE_RENAME = [{"type": "rename_columns", "params": {"mappings": {"caption": "case_title"}}}]
PAYMENT_RENAME = [{"type": "rename_columns", "params": {"mappings": {"amount": "payment_amount"}}}]


def test_multi_table_preview_supports_primary_and_lookup_without_links(
    baseline_client, baseline_pg, tmp_path
):
    imported = import_court(baseline_client, baseline_pg, name="Court Unlinked")
    workspace = imported["workspace"]
    primary_cases = imported["source"]
    payments = source_by_name(imported, "court.payments")
    assert primary_cases["name"] == "court.cases"
    assert payments["source_id"] != primary_cases["source_id"]
    assert imported["capabilities"]["refine"] is True
    assert imported["capabilities"]["refine_mode"] == "multi_table"
    assert [m["qualified_name"] for m in imported["capabilities"]["refine_members"]] == [
        "court.cases",
        "court.case_status",
        "court.payments",
    ]
    assert all(m["eligible"] for m in imported["capabilities"]["refine_members"])

    before = capture_public_state(
        baseline_client, tmp_path, workspace["workspace_id"], primary_cases["source_id"]
    )
    assert len(before["snapshots"]) == 3 and before["relationships"] == []

    # Empty recipe loads the selected non-primary table's raw unprefixed schema and rows.
    empty_payments = refine_preview(baseline_client, workspace, payments["source_id"], [])
    assert empty_payments.status_code == 200, empty_payments.json
    assert empty_payments.json["row_count"] == 5
    assert empty_payments.json["target"]["qualified_name"] == "court.payments"
    assert empty_payments.json["target"]["schema_name"] == "court"
    assert empty_payments.json["target"]["table_name"] == "payments"
    assert empty_payments.json["target"]["alias"] == "payments"
    assert empty_payments.json["target"]["role"] == "lookup"
    assert [f["name"] for f in empty_payments.json["schema"]] == ["payment_id", "case_id", "amount", "paid_at"]

    # Non-empty recipe on non-primary table previews independently of workspace primary.
    payments_preview = refine_preview(baseline_client, workspace, payments["source_id"], PAYMENT_RENAME)
    assert payments_preview.status_code == 200, payments_preview.json
    assert payments_preview.json["row_count"] == 5
    assert [f["name"] for f in payments_preview.json["schema"]] == [
        "payment_id",
        "case_id",
        "payment_amount",
        "paid_at",
    ]
    assert payments_preview.json["source_fingerprint"] == payments["content_fingerprint"]
    assert payments_preview.json["dependency_impact"]["blocking"] is False

    # Out-of-workspace source is explicitly refused without mutating state.
    foreign = refine_preview(baseline_client, workspace, "src_foreign_unknown", PAYMENT_RENAME)
    assert foreign.status_code == 409, foreign.json
    assert foreign.json["error"]["code"] == "source_not_in_workspace"

    after = capture_public_state(
        baseline_client, tmp_path, workspace["workspace_id"], primary_cases["source_id"]
    )
    assert after == before and after["datasets"] == []


def test_same_local_table_name_across_two_schemas_resolves_and_prepares_independently(
    baseline_client, baseline_pg, tmp_path
):
    court_cases, view_cases = table("court", "cases"), table("views", "cases")
    imported_res = import_model(
        baseline_client,
        baseline_pg,
        [court_cases, view_cases],
        primary=court_cases,
        primary_mode="manual",
        name="Cross-Schema Cases",
    )
    assert imported_res.status_code == 201, imported_res.json
    imported = imported_res.json
    workspace = imported["workspace"]
    court_source, view_source = imported["sources"]
    assert [item["name"] for item in imported["sources"]] == ["court.cases", "views.cases"]
    assert [member["alias"] for member in workspace["sources"]] == ["cases", "cases_2"]
    before = capture_public_state(baseline_client, tmp_path, workspace["workspace_id"])

    primary_preview = refine_preview(baseline_client, workspace, court_source["source_id"], CASE_RENAME)
    assert primary_preview.status_code == 200, primary_preview.json
    assert primary_preview.json["target"]["qualified_name"] == "court.cases"
    assert primary_preview.json["target"]["alias"] == "cases"
    assert primary_preview.json["row_count"] == 4

    filter_views = [
        {"type": "filter_rows", "params": {"conditions": [{"column": "case_id", "operator": "lte", "value": "2"}]}},
    ]
    secondary_preview = refine_preview(baseline_client, workspace, view_source["source_id"], filter_views)
    assert secondary_preview.status_code == 200, secondary_preview.json
    assert secondary_preview.json["target"]["qualified_name"] == "views.cases"
    assert secondary_preview.json["target"]["schema_name"] == "views"
    assert secondary_preview.json["target"]["alias"] == "cases_2"
    assert secondary_preview.json["row_count"] == 2
    assert capture_public_state(baseline_client, tmp_path, workspace["workspace_id"]) == before

    applied = refine_working(
        baseline_client,
        workspace,
        view_source["source_id"],
        filter_views,
        "apply-views-cases-filter",
        source_fingerprint=secondary_preview.json["source_fingerprint"],
    )
    assert applied.status_code == 200, applied.json
    new_ws = applied.json["workspace"]
    assert new_ws["primary_source_id"] == court_source["source_id"]
    assert [m["alias"] for m in new_ws["sources"]] == ["cases", "cases_2"]
    assert [s["name"] for s in applied.json["sources"]] == ["court.cases", "views.cases"]
    assert applied.json["prepared_source_id"] == new_ws["sources"][1]["source_id"]
    assert applied.json["prepared_source_id"] != view_source["source_id"]
    assert len(snapshot_files(tmp_path)) == 3

    with psycopg.connect(**baseline_pg) as conn:
        expected_court = conn.execute("SELECT COUNT(*)::int FROM court.cases").fetchone()[0]
        expected_views = conn.execute("SELECT COUNT(*)::int FROM views.cases WHERE case_id <= 2").fetchone()[0]
    assert applied.json["sources"][0]["row_count"] == expected_court == 4
    assert applied.json["sources"][1]["row_count"] == expected_views == 2


def test_multi_table_apply_validates_dependencies_reports_coverage_and_reopens_offline(
    baseline_client, baseline_pg, tmp_path, monkeypatch
):
    imported = import_court(baseline_client, baseline_pg, name="Court Linked")
    activate_declared_links(baseline_client, imported)

    workspace_id = imported["workspace"]["workspace_id"]
    primary_id = imported["source"]["source_id"]
    payments_id = source_by_name(imported, "court.payments")["source_id"]
    status_id = source_by_name(imported, "court.case_status")["source_id"]

    before = capture_public_state(baseline_client, tmp_path, workspace_id, primary_id)
    assert len(before["relationships"]) == 2
    assert all(rel["is_active"] and rel["is_confirmed"] for rel in before["relationships"])
    payments_link_id = next(
        rel["relationship_id"]
        for rel in before["relationships"]
        if payments_id in (rel["left_source_id"], rel["right_source_id"])
    )
    status_link_id = next(
        rel["relationship_id"]
        for rel in before["relationships"]
        if status_id in (rel["left_source_id"], rel["right_source_id"])
    )

    # 1. Valid non-primary preparation on court.payments preserves cases as primary and reuses unchanged snapshots.
    payment_recipe = [
        {"type": "rename_columns", "params": {"mappings": {"amount": "payment_amount"}}},
        {
            "type": "extract_date_component",
            "params": {"column": "paid_at", "component": "year", "new_column": "paid_year"},
        },
    ]
    preview_res = refine_preview(baseline_client, before["workspace"], payments_id, payment_recipe)
    assert preview_res.status_code == 200, preview_res.json
    assert preview_res.json["dependency_impact"]["blocking"] is False

    apply_res = refine_working(
        baseline_client,
        before["workspace"],
        payments_id,
        payment_recipe,
        "apply-court-payments-v1",
        source_fingerprint=preview_res.json["source_fingerprint"],
    )
    assert apply_res.status_code == 200, apply_res.json
    applied = apply_res.json
    new_ws = applied["workspace"]
    assert new_ws["workspace_id"] != workspace_id
    assert new_ws["primary_source_id"] == primary_id
    assert [m["alias"] for m in new_ws["sources"]] == ["cases", "case_status", "payments"]
    assert len(snapshot_files(tmp_path)) == 4
    assert applied["prepared_source_id"] != payments_id
    assert applied["replaced_source_id"] == payments_id
    assert applied["identity_map"]["source_ids"][primary_id] == primary_id
    assert applied["identity_map"]["source_ids"][status_id] == status_id
    assert applied["identity_map"]["source_ids"][payments_id] == applied["prepared_source_id"]
    assert payments_link_id in applied["identity_map"]["relationship_ids"]
    assert status_link_id in applied["identity_map"]["relationship_ids"]
    assert baseline_client.get("/api/datahub/datasets").json == {"datasets": []}

    # Original workspace and its links remain completely intact.
    assert baseline_client.get(f"/api/data-workspaces/{workspace_id}").json["workspace"] == before["workspace"]
    assert baseline_client.get(f"/api/data-workspaces/{workspace_id}/relationships").json["relationships"] == before["relationships"]

    # Post-apply grouped payment totals match direct PostgreSQL SQL.
    with psycopg.connect(**baseline_pg) as conn:
        expected_status_totals = {
            status_label: (row_count, total_amount)
            for status_label, row_count, total_amount in conn.execute(
                """
                SELECT COALESCE(s.label, '<Missing status>'), COUNT(*)::int, SUM(p.amount)::int
                FROM court.payments AS p
                LEFT JOIN court.cases AS c ON c.case_id = p.case_id
                LEFT JOIN court.case_status AS s ON s.status_id = c.status_id
                GROUP BY 1
                """
            ).fetchall()
        }
    analytics_res = baseline_client.post(
        "/api/analytics/query",
        json={
            "source": {"kind": "workspace", "analysis_context": applied["analysis_context"]},
            "query": {
                "group_by": [{"field": "case_status.label"}],
                "measures": [
                    {"id": "paid_total", "field": "payments.payment_amount", "aggregation": "sum"},
                    {"id": "paid_rows", "field": "payments.payment_id", "aggregation": "count"},
                ],
            },
        },
    )
    assert analytics_res.status_code == 200, analytics_res.json
    observed_totals = {
        (row["case_status.label"] or "<Missing status>"): (int(row["paid_rows"]), int(row["paid_total"]))
        for row in analytics_res.json["rows"]
    }
    assert observed_totals == expected_status_totals

    # 2. Dropping an active join key is reported in preview and refused on apply with the relationship named.
    drop_key = [{"type": "remove_columns", "params": {"columns": ["case_id"]}}]
    drop_preview = refine_preview(baseline_client, before["workspace"], payments_id, drop_key)
    assert drop_preview.status_code == 200, drop_preview.json
    assert drop_preview.json["dependency_impact"]["blocking"] is True
    assert drop_preview.json["dependency_impact"]["relationships"][0]["relationship_id"] == payments_link_id

    snaps_before_block = snapshot_files(tmp_path)
    drop_apply = refine_working(baseline_client, before["workspace"], payments_id, drop_key, "drop-payments-key")
    assert drop_apply.status_code == 409, drop_apply.json
    assert drop_apply.json["error"]["code"] == "refine_relationship_conflict"
    assert payments_link_id in drop_apply.json["error"]["relationship_ids"]
    assert snapshot_files(tmp_path) == snaps_before_block

    # 3. Introducing duplicate keys on the unique lookup side blocks Apply and prevents silent row multiplication.
    dup_status = [
        {"type": "replace_values", "params": {"columns": ["status_id"], "replacements": [{"from": 2, "to": 1}]}}
    ]
    dup_apply = refine_working(baseline_client, before["workspace"], status_id, dup_status, "dup-status-key")
    assert dup_apply.status_code == 409, dup_apply.json
    assert dup_apply.json["error"]["code"] == "refine_relationship_conflict"
    assert status_link_id in dup_apply.json["error"]["relationship_ids"]
    assert snapshot_files(tmp_path) == snaps_before_block

    # Unmodified active model still executes at exact baseline (5, 77).
    baseline_frame = execute_analysis_context(resolve_active_model_analysis_context(workspace_id))["dataframe"]
    assert (len(baseline_frame), int(baseline_frame["payments.amount"].sum())) == (5, 77)

    # 4. Valid lookup filter shifts coverage, reports unmatched keys, and matches direct SQL after offline save/reopen.
    filter_status = [
        {"type": "filter_rows", "params": {"conditions": [{"column": "status_id", "operator": "neq", "value": "2"}]}}
    ]
    coverage_apply = refine_working(
        baseline_client, new_ws, status_id, filter_status, "filter-case-status-v1"
    )
    assert coverage_apply.status_code == 200, coverage_apply.json
    coverage_rel = coverage_apply.json["dependency_impact"]["relationships"][0]
    assert coverage_rel["coverage_change"]["changed"] is True
    assert coverage_rel["coverage_change"]["before"]["matched_distinct_keys"] == 2
    assert coverage_rel["coverage_change"]["after"]["matched_distinct_keys"] == 1
    assert coverage_rel["coverage_change"]["after"]["left_unmatched_key_count"] == 1

    filtered_ws = coverage_apply.json["workspace"]
    save_res = baseline_client.post(
        "/api/datahub/saved-datasets",
        json={
            "request_id": "save-prepared-court-model-v1",
            "name": "Prepared Court Model",
            "kind": "current",
            "workspace_id": filtered_ws["workspace_id"],
            "workspace_version": filtered_ws["version"],
            "source_id": filtered_ws["primary_source_id"],
        },
    )
    assert save_res.status_code == 201, save_res.json
    saved_model = save_res.json["dataset"]
    assert saved_model["kind"] == "model"
    assert saved_model["primary_source_id"] == primary_id
    assert len(saved_model["lineage"]["prepared_sources"]) == 2

    with psycopg.connect(**baseline_pg) as conn:
        expected_filtered_totals = {
            status_label: (row_count, total_amount)
            for status_label, row_count, total_amount in conn.execute(
                """
                WITH filtered_status AS (SELECT * FROM court.case_status WHERE status_id <> 2)
                SELECT COALESCE(s.label, '<Missing status>'), COUNT(*)::int, SUM(p.amount)::int
                FROM court.payments AS p
                LEFT JOIN court.cases AS c ON c.case_id = p.case_id
                LEFT JOIN filtered_status AS s ON s.status_id = c.status_id
                GROUP BY 1
                """
            ).fetchall()
        }
    assert expected_filtered_totals == {"Status 1": (2, 30), "<Missing status>": (3, 47)}

    def fail_on_postgres(*args, **kwargs):
        pytest.fail("Reopening saved prepared multi-table model attempted PostgreSQL connection.")

    monkeypatch.setattr(psycopg, "connect", fail_on_postgres)
    reopened = baseline_client.post(f"/api/datahub/datasets/{saved_model['dataset_id']}/open", json={})
    assert reopened.status_code == 200, reopened.json
    reopened_body = reopened.json
    assert reopened_body["workspace"]["primary_source_id"] == primary_id
    assert reopened_body["capabilities"]["refine"] is True
    assert len(reopened_body["capabilities"]["refine_members"]) == 3
    assert all(m["eligible"] for m in reopened_body["capabilities"]["refine_members"])

    reopened_analytics = baseline_client.post(
        "/api/analytics/query",
        json={
            "source": {"kind": "workspace", "analysis_context": reopened_body["analysis_context"]},
            "query": {
                "group_by": [{"field": "case_status.label"}],
                "measures": [
                    {"id": "paid_total", "field": "payments.payment_amount", "aggregation": "sum"},
                    {"id": "paid_rows", "field": "payments.payment_id", "aggregation": "count"},
                ],
            },
        },
    )
    assert reopened_analytics.status_code == 200, reopened_analytics.json
    reopened_totals = {
        (row["case_status.label"] or "<Missing status>"): (int(row["paid_rows"]), int(row["paid_total"]))
        for row in reopened_analytics.json["rows"]
    }
    assert reopened_totals == expected_filtered_totals


def test_direct_sql_reference_matches_active_court_model_grain_and_missing_key_totals(
    baseline_client, baseline_pg
):
    imported = import_court(baseline_client, baseline_pg, name="Court SQL Reference")
    activate_declared_links(baseline_client, imported)

    workspace_id = imported["workspace"]["workspace_id"]
    cases_source_id = imported["source"]["source_id"]
    payments_source_id = source_by_name(imported, "court.payments")["source_id"]
    assert imported["model_primary_table"] == {"schema": "court", "table": "cases"}
    assert imported["workspace"]["primary_source_id"] == cases_source_id

    active_context = resolve_active_model_analysis_context(workspace_id)
    bundle = execute_analysis_context(active_context)
    lineage, frame = bundle["analysis_lineage"], bundle["dataframe"]
    assert lineage["primary_source_id"] == cases_source_id
    assert lineage["primary_grain"] == {
        "source_id": payments_source_id,
        "source_alias": "payments",
        "derived": True,
        "workspace_primary_source_id": cases_source_id,
        "anchored_join_order": True,
    }

    expected_groups = {
        ("<Missing case>", "<Missing status>"): (1, 7),
        ("A", "Status 1"): (2, 30),
        ("B", "Status 2"): (1, 35),
        ("D", "<Missing status>"): (1, 5),
    }
    expected_status_totals = {"Status 1": 30, "Status 2": 35, "<Missing status>": 12}

    with psycopg.connect(**baseline_pg) as conn:
        sql_summary = conn.execute(
            """
            SELECT COUNT(*)::int, SUM(p.amount)::int
            FROM court.payments AS p
            LEFT JOIN court.cases AS c ON c.case_id = p.case_id
            LEFT JOIN court.case_status AS s ON s.status_id = c.status_id
            """
        ).fetchone()
        sql_grouped = {
            (case_group, status_group): (row_count, total_amount)
            for case_group, status_group, row_count, total_amount in conn.execute(
                """
                SELECT
                    COALESCE(c.caption, '<Missing case>') AS case_group,
                    COALESCE(s.label, '<Missing status>') AS status_group,
                    COUNT(*)::int AS payment_rows,
                    SUM(p.amount)::int AS total_amount
                FROM court.payments AS p
                LEFT JOIN court.cases AS c ON c.case_id = p.case_id
                LEFT JOIN court.case_status AS s ON s.status_id = c.status_id
                GROUP BY 1, 2
                ORDER BY 1, 2
                """
            ).fetchall()
        }

    assert sql_summary == (5, 77) and sql_grouped == expected_groups
    assert (len(frame), int(frame["payments.amount"].sum())) == (5, 77)
    assert frame["payments.payment_id"].is_unique

    grouped_frame = (
        frame.assign(
            case_group=frame["cases.caption"].fillna("<Missing case>"),
            status_group=frame["case_status.label"].fillna("<Missing status>"),
        )
        .groupby(["case_group", "status_group"])["payments.amount"]
        .agg(["count", "sum"])
    )
    observed_groups = {
        key: (int(row["count"]), int(row["sum"])) for key, row in grouped_frame.iterrows()
    }
    assert observed_groups == expected_groups

    analytics_res = baseline_client.post(
        "/api/analytics/query",
        json={
            "source": {"kind": "workspace", "analysis_context": active_context},
            "query": {
                "group_by": [{"field": "case_status.label"}],
                "measures": [{"id": "paid_total", "field": "payments.amount", "aggregation": "sum"}],
            },
        },
    )
    assert analytics_res.status_code == 200, analytics_res.json
    assert analytics_res.json["summary"] == {"paid_total": 77}
    analytics_by_status = {
        (row["case_status.label"] or "<Missing status>"): int(row["paid_total"])
        for row in analytics_res.json["rows"]
    }
    assert analytics_by_status == expected_status_totals
