"""Disposable PostgreSQL entrypoint and local fixtures for Power Query verification."""

import psycopg
import pytest

from backend.routes.analytics import analytics_bp

from .power_query_multi_table_cases import (
    test_direct_sql_reference_matches_active_court_model_grain_and_missing_key_totals,
    test_multi_table_apply_validates_dependencies_reports_coverage_and_reopens_offline,
    test_multi_table_preview_supports_primary_and_lookup_without_links,
    test_same_local_table_name_across_two_schemas_resolves_and_prepares_independently,
)
from .power_query_single_table_cases import (
    test_apply_and_retry_returns_full_working_copy_replays_idempotently_and_rejects_conflicting_reuse,
    test_save_and_reopen_prepared_postgres_copy_uses_stored_snapshots_without_connecting,
    test_single_table_preview_counts_full_snapshot_bounds_sample_and_leaves_catalog_unchanged,
    test_stale_workspace_version_is_rejected_without_creating_derived_copy,
)


@pytest.fixture(scope="module")
def baseline_pg(pg_model):
    """Add a 135-row synthetic ledger table so 100-row preview sampling and full counts diverge."""
    with psycopg.connect(**pg_model, autocommit=True) as conn:
        conn.execute(
            """
            CREATE SCHEMA baseline;
            CREATE TABLE baseline.ledger_entries (
                entry_id integer PRIMARY KEY,
                category text NOT NULL,
                amount integer NOT NULL
            );
            INSERT INTO baseline.ledger_entries
            SELECT
                i,
                CASE WHEN i % 5 = 0 THEN 'waived' ELSE 'posted' END,
                i * 10
            FROM generate_series(1, 135) AS i;
            """
        )
        try:
            yield pg_model
        finally:
            conn.execute("DROP SCHEMA IF EXISTS baseline CASCADE")


@pytest.fixture
def baseline_client(client):
    if "analytics" not in client.application.blueprints:
        client.application.register_blueprint(analytics_bp)
    return client


__all__ = [
    "baseline_client",
    "baseline_pg",
    "test_apply_and_retry_returns_full_working_copy_replays_idempotently_and_rejects_conflicting_reuse",
    "test_direct_sql_reference_matches_active_court_model_grain_and_missing_key_totals",
    "test_multi_table_apply_validates_dependencies_reports_coverage_and_reopens_offline",
    "test_multi_table_preview_supports_primary_and_lookup_without_links",
    "test_same_local_table_name_across_two_schemas_resolves_and_prepares_independently",
    "test_save_and_reopen_prepared_postgres_copy_uses_stored_snapshots_without_connecting",
    "test_single_table_preview_counts_full_snapshot_bounds_sample_and_leaves_catalog_unchanged",
    "test_stale_workspace_version_is_rejected_without_creating_derived_copy",
]
