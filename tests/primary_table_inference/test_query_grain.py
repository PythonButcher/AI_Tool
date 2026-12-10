"""Compare execution after recommendation to queries on the original fixture."""

import pandas as pd
import psycopg
import pytest

from backend.services.relationship_execution import execute_analysis_context, resolve_active_model_analysis_context

from .test_postgres_import import import_model, table


def workspace_path(saved):
    return f"/api/data-workspaces/{saved['workspace']['workspace_id']}"


def confirm_candidates(client, saved):
    path = workspace_path(saved)
    response = client.post(f"{path}/relationship-candidates")
    assert response.status_code == 200, response.json
    candidates = response.json["candidates"]
    assert len(candidates) == 2
    for candidate in candidates:
        response = client.post(f"{path}/relationships", json={**candidate, "is_active": True, "is_confirmed": True})
        assert response.status_code == 201, response.json
        assert response.json["relationship"]["is_active"]


def execute(saved):
    return execute_analysis_context(resolve_active_model_analysis_context(saved["workspace"]["workspace_id"]))


def sql_rows(settings, statement):
    with psycopg.connect(**settings) as conn:
        return conn.execute(statement).fetchall()


@pytest.fixture
def court_model(client, pg_model):
    selection = [table("court", name) for name in ("case_status", "payments", "cases")]
    response = import_model(client, pg_model, selection, primary=selection[0])
    assert response.status_code == 201, response.json
    return response.json


@pytest.fixture
def active_court(client, court_model):
    confirm_candidates(client, court_model)
    return execute(court_model)


def test_recommended_case_subject_supplies_case_rows_before_links_are_active(court_model, pg_model):
    bundle = execute(court_model)
    assert len(bundle["dataframe"]) == sql_rows(pg_model, "SELECT count(*) FROM court.cases")[0][0]
    assert court_model["analysis_context"]["source_ids"] == [court_model["source"]["source_id"]]


def test_activating_lookups_derives_payment_grain_without_changing_saved_primary(court_model, active_court):
    lineage = active_court["analysis_lineage"]
    expected_case_id = court_model["source"]["source_id"]
    payment_source = next(source["source_id"] for source in court_model["sources"] if source["name"] == "court.payments")
    assert lineage["primary_source_id"] == expected_case_id
    assert lineage["primary_grain"] == {
        "source_id": payment_source, "source_alias": "payments", "derived": True,
        "workspace_primary_source_id": expected_case_id, "anchored_join_order": True,
    }


def test_payment_total_matches_sql_without_multiplying_rows(active_court, pg_model):
    expected, = sql_rows(pg_model, "SELECT count(*), sum(amount) FROM court.payments")
    data = active_court["dataframe"]
    assert (len(data), data["payments.amount"].sum()) == expected
    assert data["payments.payment_id"].is_unique


def test_null_foreign_key_retains_the_payment_without_case_attributes(active_court, pg_model):
    expected = sql_rows(pg_model, "SELECT payment_id, amount FROM court.payments WHERE case_id IS NULL")
    data = active_court["dataframe"]
    null_row = data.loc[data["payments.case_id"].isna()]
    assert list(null_row[["payments.payment_id", "payments.amount"]].itertuples(index=False, name=None)) == expected
    assert null_row["cases.caption"].isna().all()


def test_grouped_amounts_across_two_lookup_hops_match_postgres(active_court, pg_model):
    expected = dict(sql_rows(pg_model, """
        SELECT COALESCE(label, 'No status'), SUM(amount)
        FROM court.payments LEFT JOIN court.cases USING (case_id)
        LEFT JOIN court.case_status USING (status_id) GROUP BY 1
    """))
    data = active_court["dataframe"]
    totals = data.groupby(data["case_status.label"].fillna("No status"))["payments.amount"].sum()
    assert totals.to_dict() == expected


def test_lookup_case_ids_keep_their_distinct_grain_for_repeated_payments(active_court, pg_model):
    expected = sql_rows(pg_model, "SELECT count(DISTINCT case_id) FROM court.payments")[0][0]
    data = active_court["dataframe"]
    case_source = active_court["analysis_lineage"]["primary_source_id"]
    assert data["cases.case_id"].nunique() == expected
    assert active_court["analysis_lineage"]["lookup_measure_grains"][case_source]["key_fields"] == ["cases.case_id"]


def test_manual_fact_selection_does_not_flatten_a_competing_fact(client, pg_model):
    sales, stock, customers = [table("commerce", name) for name in ("sales", "inventory", "customers")]
    response = import_model(client, pg_model, [sales, stock, customers], primary=sales, primary_mode="manual")
    assert response.status_code == 201, response.json
    confirm_candidates(client, response.json)
    bundle = execute(response.json)
    data = bundle["dataframe"]
    assert data["sales.revenue"].sum() == sql_rows(pg_model, "SELECT sum(revenue) FROM commerce.sales")[0][0]
    assert "inventory.stock" not in data
    excluded, = bundle["analysis_lineage"]["excluded_sources"]
    assert excluded["source_alias"] == "inventory"


def test_reopen_replays_the_same_analysis_from_saved_snapshots(client, court_model, monkeypatch):
    confirm_candidates(client, court_model)
    before = execute(court_model)

    def unexpected_connection(**kwargs):
        pytest.fail("Saved analysis opened a PostgreSQL connection")

    monkeypatch.setattr(psycopg, "connect", unexpected_connection)
    path = court_model["workspace"]["workspace_id"]
    response = client.post(f"/api/postgres/workspaces/{path}/open")
    assert response.status_code == 200, response.json
    after = execute(response.json)
    pd.testing.assert_frame_equal(after["dataframe"], before["dataframe"])
    assert after["analysis_lineage"]["primary_grain"] == before["analysis_lineage"]["primary_grain"]
