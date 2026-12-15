"""Single-table PostgreSQL Power Query preview, apply/retry, version conflict, and save/reopen cases."""

import psycopg
import pytest

from .power_query_support import (
    LEDGER_RECIPE,
    capture_public_state,
    import_ledger,
    refine_preview,
    refine_working,
    snapshot_files,
)


def test_single_table_preview_counts_full_snapshot_bounds_sample_and_leaves_catalog_unchanged(
    baseline_client, baseline_pg, tmp_path
):
    imported = import_ledger(baseline_client, baseline_pg, name="Ledger Snapshot")
    workspace, source = imported["workspace"], imported["source"]
    assert source["row_count"] == 135
    before = capture_public_state(
        baseline_client, tmp_path, workspace["workspace_id"], source["source_id"]
    )
    assert len(before["snapshots"]) == 1

    preview_res = refine_preview(baseline_client, workspace, source["source_id"], LEDGER_RECIPE)
    assert preview_res.status_code == 200, preview_res.json
    preview = preview_res.json
    assert preview["row_count"] == 120
    assert len(preview["preview"]) == 100
    assert preview["preview"][0] == {"entry_id": 16, "category": "posted", "net_amount": 160}
    assert preview["preview"][-1] == {"entry_id": 115, "category": "waived", "net_amount": 1150}
    assert [field["name"] for field in preview["schema"]] == ["entry_id", "category", "net_amount"]
    assert preview["source_fingerprint"] == source["content_fingerprint"]
    assert preview["governance_readiness"]["status"] != "blocked"

    after = capture_public_state(
        baseline_client, tmp_path, workspace["workspace_id"], source["source_id"]
    )
    assert after == before
    assert after["datasets"] == []


def test_apply_and_retry_returns_full_working_copy_replays_idempotently_and_rejects_conflicting_reuse(
    baseline_client, baseline_pg, tmp_path
):
    imported = import_ledger(baseline_client, baseline_pg, name="Ledger Working Base")
    workspace, source = imported["workspace"], imported["source"]
    fingerprint = refine_preview(
        baseline_client, workspace, source["source_id"], LEDGER_RECIPE
    ).json["source_fingerprint"]

    applied_res = refine_working(
        baseline_client,
        workspace,
        source["source_id"],
        LEDGER_RECIPE,
        "apply-ledger-working-v1",
        source_fingerprint=fingerprint,
    )
    assert applied_res.status_code == 200, applied_res.json
    applied = applied_res.json
    assert applied["row_count"] == 120
    assert len(applied["preview"]) == 100 and applied["has_more"] is True
    assert len(applied["full_data"]) == 120
    assert applied["full_data"][0] == {"entry_id": 16, "category": "posted", "net_amount": 160}
    assert applied["full_data"][-1] == {"entry_id": 135, "category": "waived", "net_amount": 1350}
    assert applied["workspace"]["workspace_id"] != workspace["workspace_id"]
    assert applied["source"]["source_id"] != source["source_id"]
    assert applied["workspace"]["primary_source_id"] == applied["source"]["source_id"]
    assert baseline_client.get("/api/datahub/datasets").json == {"datasets": []}
    snapshots_after_apply = snapshot_files(tmp_path)
    assert len(snapshots_after_apply) == 2

    replay_res = refine_working(
        baseline_client,
        workspace,
        source["source_id"],
        LEDGER_RECIPE,
        "apply-ledger-working-v1",
        source_fingerprint=fingerprint,
    )
    assert replay_res.status_code == 200, replay_res.json
    assert replay_res.json["workspace"] == applied["workspace"]
    assert replay_res.json["source"]["source_id"] == applied["source"]["source_id"]
    assert replay_res.json["full_data"] == applied["full_data"]
    assert snapshot_files(tmp_path) == snapshots_after_apply

    alt_steps = [{"type": "rename_columns", "params": {"mappings": {"amount": "gross_amount"}}}]
    conflicting_res = refine_working(
        baseline_client,
        workspace,
        source["source_id"],
        alt_steps,
        "apply-ledger-working-v1",
        source_fingerprint=fingerprint,
    )
    assert conflicting_res.status_code == 409, conflicting_res.json
    assert conflicting_res.json["error"]["code"] == "save_request_reused"
    assert snapshot_files(tmp_path) == snapshots_after_apply
    catalog_ids = {item["source_id"] for item in baseline_client.get("/api/data-sources").json["sources"]}
    assert catalog_ids == {source["source_id"], applied["source"]["source_id"]}


def test_stale_workspace_version_is_rejected_without_creating_derived_copy(
    baseline_client, baseline_pg, tmp_path
):
    imported = import_ledger(baseline_client, baseline_pg, name="Versioned Ledger")
    workspace, source = imported["workspace"], imported["source"]

    moved_res = baseline_client.patch(
        f"/api/data-workspaces/{workspace['workspace_id']}/sources/{source['source_id']}/position",
        json={"version": workspace["version"], "position": {"x": 180, "y": 95}},
    )
    assert moved_res.status_code == 200, moved_res.json
    assert moved_res.json["workspace"]["version"] == workspace["version"] + 1
    before_stale = capture_public_state(
        baseline_client, tmp_path, workspace["workspace_id"], source["source_id"]
    )

    stale_preview = refine_preview(
        baseline_client, workspace, source["source_id"], LEDGER_RECIPE, version=workspace["version"]
    )
    assert stale_preview.status_code == 409, stale_preview.json
    assert stale_preview.json["error"]["code"] == "workspace_version_conflict"

    stale_apply = refine_working(
        baseline_client,
        workspace,
        source["source_id"],
        LEDGER_RECIPE,
        "stale-ledger-apply",
        version=workspace["version"],
    )
    assert stale_apply.status_code == 409, stale_apply.json
    assert stale_apply.json["error"]["code"] == "workspace_version_conflict"

    after_stale = capture_public_state(
        baseline_client, tmp_path, workspace["workspace_id"], source["source_id"]
    )
    assert after_stale == before_stale


def test_save_and_reopen_prepared_postgres_copy_uses_stored_snapshots_without_connecting(
    baseline_client, baseline_pg, monkeypatch
):
    imported = import_ledger(baseline_client, baseline_pg, name="Ledger To Save")
    original_workspace, original_source = imported["workspace"], imported["source"]

    working = refine_working(
        baseline_client,
        original_workspace,
        original_source["source_id"],
        LEDGER_RECIPE,
        "prepare-ledger-before-save",
    ).json
    assert baseline_client.get("/api/datahub/datasets").json == {"datasets": []}

    save_res = baseline_client.post(
        "/api/datahub/saved-datasets",
        json={
            "request_id": "save-prepared-ledger-v1",
            "name": "Prepared Ledger Entries",
            "kind": "current",
            "workspace_id": working["workspace"]["workspace_id"],
            "workspace_version": working["workspace"]["version"],
            "source_id": working["source"]["source_id"],
        },
    )
    assert save_res.status_code == 201, save_res.json
    assert save_res.json["replayed"] is False
    saved = save_res.json["dataset"]
    expected_lineage = {
        "parent_source_id": original_source["source_id"],
        "parent_content_fingerprint": original_source["content_fingerprint"],
        "parent_schema_version": original_source["schema_version"],
    }
    assert (saved["kind"], saved["revision"], saved["row_count"], saved["column_count"]) == (
        "refined",
        1,
        120,
        3,
    )
    assert saved["primary_source_id"] == working["source"]["source_id"]
    assert saved["lineage"] == expected_lineage
    assert baseline_client.get("/api/datahub/datasets").json == {"datasets": [saved]}

    with psycopg.connect(**baseline_pg) as reference_sql_conn:
        def fail_on_unexpected_postgres_connection(*args, **kwargs):
            pytest.fail("Reopening a saved prepared snapshot attempted a PostgreSQL connection.")

        monkeypatch.setattr(psycopg, "connect", fail_on_unexpected_postgres_connection)
        reopen_res = baseline_client.post(f"/api/datahub/datasets/{saved['dataset_id']}/open", json={})
        assert reopen_res.status_code == 200, reopen_res.json
        reopened = reopen_res.json

        expected_rows = [
            {"entry_id": entry_id, "category": category, "net_amount": net_amount}
            for entry_id, category, net_amount in reference_sql_conn.execute(
                """
                SELECT entry_id, category, amount AS net_amount
                FROM baseline.ledger_entries
                WHERE entry_id >= 16
                ORDER BY entry_id
                """
            ).fetchall()
        ]

    assert reopened["dataset"] == saved
    assert reopened["dataset"]["lineage"] == expected_lineage
    assert reopened["row_count"] == 120
    assert len(reopened["preview"]) == 100 and reopened["has_more"] is True
    assert reopened["full_data"] == expected_rows
    assert reopened["capabilities"]["refine"] is True
    assert reopened["capabilities"]["save_kind"] == "source"
    assert reopened["capabilities"]["refine_mode"] == "single_source"
    assert reopened["capabilities"]["refine_unavailable_reason"] is None
    assert len(reopened["capabilities"]["refine_members"]) == 1
    assert reopened["capabilities"]["refine_members"][0]["source_id"] == working["source"]["source_id"]
    assert reopened["capabilities"]["refine_members"][0]["eligible"] is True
