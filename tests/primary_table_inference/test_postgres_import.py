"""Recommendation through the picker request and real snapshot persistence."""

from uuid import uuid4

import psycopg
from psycopg import sql
import pytest

from backend.services import postgres_workspace


def table(schema, name, columns=None):
    selection = {"schema": schema, "table": name}
    if columns is not None:
        selection["columns"] = columns
    return selection


def import_model(client, settings, tables, **options):
    return client.post("/api/postgres/workspaces", json={
        "connection": settings, "name": "Fixture model", "tables": tables, **options,
    })


@pytest.mark.parametrize(("schema", "names", "subject"), [
    pytest.param("views", ["case_status", "cases"], "cases", id="large-lookup-view-prefilled"),
    pytest.param("court", ["case_status", "payments", "cases"], "cases", id="court-case-subject"),
    pytest.param("commerce", ["order_items", "customers", "orders"], "orders", id="retail-order-subject"),
])
def test_picker_prefill_recognizes_subject(client, pg_model, schema, names, subject):
    tables = [table(schema, name) for name in names]
    result = import_model(client, pg_model, tables, primary=tables[0])
    assert result.status_code == 201, result.json
    assert result.json["source"]["name"] == f"{schema}.{subject}"
    assert result.json["model_primary_table"] == table(schema, subject)
    recommendation = result.json["primary_recommendation"]
    assert recommendation["status"] == "recommended"
    assert recommendation["recommended_table"] == table(schema, subject)


def test_ambiguous_import_leaves_no_catalog_or_snapshot_writes(client, pg_model, tmp_path):
    tables = [table("commerce", name) for name in ("sales", "customers", "inventory")]
    result = import_model(client, pg_model, tables, primary=tables[0])
    assert result.status_code == 409
    assert result.json["error"]["code"] == "postgres_primary_choice_required"
    recommendation = result.json["primary_recommendation"]
    assert recommendation["recommended_table"] is None
    assert {item["table"]: item["role"] for item in recommendation["candidates"]} == {
        "customers": "reference", "inventory": "fact", "sales": "fact",
    }
    assert client.get("/api/postgres/workspaces").json == {"workspaces": []}
    assert client.get("/api/data-sources").json == {"sources": []}
    assert not (tmp_path / "snapshots").exists()


def test_manual_retry_can_choose_the_prefilled_first_table(client, pg_model):
    tables = [table("commerce", name) for name in ("inventory", "sales", "customers")]
    assert import_model(client, pg_model, tables, primary=tables[0]).status_code == 409
    saved = import_model(client, pg_model, tables, primary=tables[0], primary_mode="manual")
    assert saved.status_code == 201, saved.json
    assert saved.json["model_primary_table"] == tables[0]
    assert saved.json["primary_recommendation"]["status"] == "requires_choice"
    assert len(client.get("/api/postgres/workspaces").json["workspaces"]) == 1


def test_legacy_nonfirst_override_preserves_lookup_as_model_primary(client, pg_model):
    cases, status = table("court", "cases"), table("court", "case_status")
    saved = import_model(client, pg_model, [cases, status], primary=status)
    assert saved.status_code == 201, saved.json
    assert saved.json["model_primary_table"] == status
    assert saved.json["source"]["name"] == "court.case_status"
    assert saved.json["primary_recommendation"]["recommended_table"] == cases


def test_explicit_auto_ignores_nonfirst_legacy_value(client, pg_model):
    cases, status = table("court", "cases"), table("court", "case_status")
    saved = import_model(client, pg_model, [cases, status], primary=status, primary_mode="auto")
    assert saved.status_code == 201, saved.json
    assert saved.json["model_primary_table"] == cases


@pytest.mark.parametrize("options", [
    pytest.param({"primary_mode": "manual"}, id="manual-mode-requires-choice"),
    pytest.param({"primary_mode": "manual", "primary": table("other", "cases")}, id="outside-selected-qualified-identity"),
    pytest.param({"primary_mode": None}, id="invalid-primary-mode"),
    pytest.param({"primary_mode": "auto", "primary": None}, id="automatic-primary-must-be-omitted-or-qualified"),
])
def test_invalid_primary_request_fails_before_postgres(client, monkeypatch, options):
    def unexpected_connection(**kwargs):
        pytest.fail("Invalid primary input reached PostgreSQL")
    monkeypatch.setattr(psycopg, "connect", unexpected_connection)
    result = import_model(client, {}, [table("court", "cases")], **options)
    assert result.status_code == 400
    assert result.json["error"]["code"] == "invalid_postgres_request"


def test_reopen_keeps_manual_primary_without_rerunning_inference(client, pg_model, monkeypatch):
    status, cases = table("court", "case_status"), table("court", "cases")
    saved = import_model(client, pg_model, [status, cases], primary=status, primary_mode="manual").json
    workspace_id = saved["workspace"]["workspace_id"]

    def unexpected_call(*args, **kwargs):
        pytest.fail("Reopen attempted to inspect or infer again")

    monkeypatch.setattr(psycopg, "connect", unexpected_call)
    monkeypatch.setattr(postgres_workspace, "recommend_primary_table", unexpected_call)
    result = client.post(f"/api/postgres/workspaces/{workspace_id}/open")
    assert result.status_code == 200, result.json
    assert "primary_recommendation" not in result.json
    assert result.json["workspace"]["primary_source_id"] == saved["source"]["source_id"]
    assert result.json["full_data"] == saved["full_data"]


def test_unprojected_foreign_key_is_metadata_only_and_does_not_make_join_proposal(client, pg_model):
    cases = table("court", "cases", ["case_id"])
    payment = table("court", "payments", ["payment_id", "amount"])
    response = import_model(client, pg_model, [cases, payment])
    assert response.status_code == 201, response.json
    assert response.json["source"]["name"] == "court.payments"
    reference, _ = response.json["primary_recommendation"]["candidates"]
    relation, = reference["grain_evidence"]["relationships"]
    assert reference["role"] == "reference"
    assert (relation["state"], relation["usable_for_join"], relation["local_fields"]) == ("metadata_only", False, [])
    path = f"/api/data-workspaces/{response.json['workspace']['workspace_id']}/relationship-candidates"
    assert client.post(path).json == {"candidates": []}


@pytest.fixture(scope="module")
def review_model(pg_model):
    reader_name = f"phase16_reader_{uuid4().hex}"
    reader = sql.Identifier(reader_name)
    with psycopg.connect(**pg_model, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE ROLE {} LOGIN").format(reader))
        try:
            conn.execute("""
                CREATE SCHEMA primary_review;
                CREATE TABLE primary_review.statuses (id int PRIMARY KEY, code text, label text);
                CREATE TABLE primary_review.cases (id int PRIMARY KEY,
                    status_id int REFERENCES primary_review.statuses, caption text, opened_at date);
                CREATE TABLE primary_review.payments (id int PRIMARY KEY,
                    case_id int REFERENCES primary_review.cases, amount int);
                INSERT INTO primary_review.statuses VALUES (1, 'O', 'Open'), (2, 'C', 'Closed');
                INSERT INTO primary_review.cases VALUES (1, 1, 'One', '2026-01-01'), (2, 1, 'Two', '2026-01-02'),
                    (3, 2, 'Three', '2026-01-03');
                INSERT INTO primary_review.payments VALUES (1, 1, 40), (2, 1, 50), (3, 2, 60);
                CREATE TABLE primary_review.airports (id int PRIMARY KEY, name text);
                CREATE TABLE primary_review.flights (id int PRIMARY KEY, origin int REFERENCES primary_review.airports,
                    destination int REFERENCES primary_review.airports, fare int);
                INSERT INTO primary_review.airports VALUES (1, 'A'), (2, 'B'), (3, 'C');
                INSERT INTO primary_review.flights VALUES (1, 1, 2, 300), (2, 1, 3, 400);
                CREATE TABLE primary_review.parent (a int, b int, label text, PRIMARY KEY (a, b));
                CREATE TABLE primary_review.child (id int PRIMARY KEY, cb int, ca int, amount int,
                    FOREIGN KEY (cb, ca) REFERENCES primary_review.parent (b, a));
                INSERT INTO primary_review.parent VALUES (1, 2, 'First'), (1, 3, 'Second');
                INSERT INTO primary_review.child VALUES (1, 2, 1, 400), (2, 3, 1, 500);
                CREATE TABLE primary_review.refs (id int, label text, secret_code text, UNIQUE (id, secret_code));
                CREATE TABLE primary_review.activity (id int PRIMARY KEY, ref_id int, amount int, secret_ref text,
                    FOREIGN KEY (ref_id, secret_ref) REFERENCES primary_review.refs (id, secret_code));
                INSERT INTO primary_review.refs VALUES (1, 'A', 'hidden A'), (2, 'B', 'hidden B');
                INSERT INTO primary_review.activity VALUES (1, 1, 10, 'hidden A'), (2, 1, 15, 'hidden A'), (3, 2, 20, 'hidden B');
                CREATE TABLE primary_review.customers (id int PRIMARY KEY, name text, segment text);
                CREATE TABLE primary_review.orders (id int PRIMARY KEY, customer_id int REFERENCES primary_review.customers,
                    ordered_at date, total_amount int);
                CREATE TABLE primary_review.items (id int PRIMARY KEY, order_id int REFERENCES primary_review.orders, qty int);
                INSERT INTO primary_review.customers VALUES (1, 'Alpha', 'Retail'), (2, 'Beta', 'Wholesale');
                INSERT INTO primary_review.orders VALUES (1, 1, '2026-01-01', 200), (2, 1, '2026-01-03', 300),
                    (3, 2, '2026-01-04', 900);
                INSERT INTO primary_review.items VALUES (1, 1, 5), (2, 1, 8), (3, 2, 9);
            """)
            conn.execute(sql.SQL("GRANT USAGE ON SCHEMA primary_review TO {}").format(reader))
            conn.execute(sql.SQL("GRANT SELECT (id, label) ON primary_review.refs TO {}").format(reader))
            conn.execute(sql.SQL("GRANT SELECT (id, ref_id, amount) ON primary_review.activity TO {}").format(reader))
            yield {**pg_model, "user": reader_name}
        finally:
            conn.execute(sql.SQL("DROP OWNED BY {}").format(reader))
            conn.execute(sql.SQL("DROP ROLE {}").format(reader))


@pytest.mark.parametrize(("names", "winner", "lookup"), [
    pytest.param(["statuses", "cases", "payments"], "cases", "statuses", id="subject-with-multicolumn-lookup"),
    pytest.param(["statuses", "cases"], "cases", "statuses", id="two-table-dated-and-described-fact"),
    pytest.param(["airports", "flights"], "flights", "airports", id="two-foreign-keys-to-one-lookup"),
    pytest.param(["customers", "orders", "items"], "orders", "customers", id="subject-with-date-and-measure"),
])
def test_review_model_recommends_subject_from_picker_prefill(client, pg_model, review_model, names, winner, lookup):
    tables = [table("primary_review", name) for name in names]
    result = import_model(client, pg_model, tables, primary=tables[0])
    assert result.status_code == 201, result.json
    assert result.json["model_primary_table"] == table("primary_review", winner)
    candidates = {candidate["table"]: candidate for candidate in result.json["primary_recommendation"]["candidates"]}
    assert candidates[lookup]["role"] == "reference"


def test_reordered_composite_foreign_key_stays_metadata_only_when_omitted(client, pg_model, review_model):
    tables = [table("primary_review", "parent", ["a", "b"]), table("primary_review", "child", ["id", "amount"])]
    result = import_model(client, pg_model, tables)
    assert result.status_code == 201, result.json
    assert result.json["source"]["name"] == "primary_review.child"
    reference = next(candidate for candidate in result.json["primary_recommendation"]["candidates"] if candidate["table"] == "parent")
    relation, = reference["grain_evidence"]["relationships"]
    assert reference["reason_codes"] == ["identity_only_declared_reference"]
    assert relation["remote_fields"] == ["b", "a"] and relation["state"] == "metadata_only"
    workspace_id = result.json["workspace"]["workspace_id"]
    assert client.post(f"/api/data-workspaces/{workspace_id}/relationship-candidates").json == {"candidates": []}


def test_restricted_composite_constraints_stay_out_of_recommendation(client, review_model):
    tables = [table("primary_review", "refs"), table("primary_review", "activity")]
    result = import_model(client, review_model, tables, primary_mode="manual", primary=tables[1])
    assert result.status_code == 201, result.json
    rec = result.json["primary_recommendation"]
    ref = next(candidate for candidate in rec["candidates"] if candidate["table"] == "refs")
    key, = ref["grain_evidence"]["keys"]
    relation, = ref["grain_evidence"]["relationships"]
    assert key["fields"] == ["id"] and key["kind"] == "observed_identifier" and key["state"] == "verified"
    assert relation["kind"] == "profiled_field_match" and relation["local_fields"] == ["ref_id"]
    assert rec["recommended_table"] == tables[1]
