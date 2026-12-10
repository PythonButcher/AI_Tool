"""Disposable databases and the production PostgreSQL import route."""

import os
from uuid import uuid4

import psycopg
from psycopg import sql
import pytest

from backend.db import backend_db
from backend.services import postgres_workspace, workspace_context
from tests.test_postgres_workspace import app_client


@pytest.fixture(scope="session")
def pg_model():
    port = os.environ.get("AI_TOOL_DISPOSABLE_PG_PORT")
    if not port:
        pytest.fail("Set AI_TOOL_DISPOSABLE_PG_PORT to a disposable local cluster with a pgfixture role.")
    admin = {"host": "127.0.0.1", "port": int(port), "user": "pgfixture", "dbname": "postgres", "sslmode": "disable"}
    name = f"primary_inference_{uuid4().hex}"
    ident = sql.Identifier(name)
    with psycopg.connect(**admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(ident))
        try:
            settings = {**admin, "dbname": name}
            with psycopg.connect(**settings) as fixture:
                fixture.execute("""
                    CREATE SCHEMA court;
                    CREATE TABLE court.case_status (status_id integer PRIMARY KEY, label text);
                    CREATE TABLE court.cases (case_id integer PRIMARY KEY,
                        status_id integer REFERENCES court.case_status, opened_at date, caption text);
                    CREATE TABLE court.payments (payment_id integer PRIMARY KEY,
                        case_id integer REFERENCES court.cases, amount integer, paid_at date);
                    INSERT INTO court.case_status SELECT i, 'Status ' || i FROM generate_series(1, 20) i;
                    INSERT INTO court.cases VALUES (1, 1, '2026-01-01', 'A'), (2, 2, '2026-01-02', 'B'),
                        (3, 1, '2026-01-03', 'C'), (4, null, '2026-01-04', 'D');
                    INSERT INTO court.payments VALUES (1, 1, 10, '2026-01-06'), (2, 1, 20, '2026-01-07'),
                        (3, 2, 35, '2026-01-08'), (4, 4, 5, '2026-01-09'), (5, null, 7, '2026-01-10');
                    CREATE SCHEMA views;
                    CREATE VIEW views.case_status AS SELECT * FROM court.case_status;
                    CREATE VIEW views.cases AS SELECT * FROM court.cases;
                    CREATE SCHEMA commerce;
                    CREATE TABLE commerce.customers (customer_id integer PRIMARY KEY, name text);
                    CREATE TABLE commerce.orders (order_id integer PRIMARY KEY,
                        customer_id integer REFERENCES commerce.customers, ordered_at date, channel text);
                    CREATE TABLE commerce.order_items (item_id integer PRIMARY KEY,
                        order_id integer NOT NULL REFERENCES commerce.orders, quantity integer);
                    CREATE TABLE commerce.sales (sale_id integer PRIMARY KEY,
                        customer_id integer REFERENCES commerce.customers, revenue integer);
                    CREATE TABLE commerce.inventory (inventory_id integer PRIMARY KEY,
                        customer_id integer REFERENCES commerce.customers, stock integer);
                    INSERT INTO commerce.customers VALUES (1, 'A'), (2, 'B');
                    INSERT INTO commerce.orders VALUES (1, 1, '2026-01-01', 'web'), (2, 1, '2026-01-02', 'store'),
                        (3, 2, '2026-01-03', 'store');
                    INSERT INTO commerce.order_items VALUES (1, 1, 6), (2, 1, 7), (3, 2, 8);
                    INSERT INTO commerce.sales VALUES (1, 1, 40), (2, 1, 30), (3, 2, 20);
                    INSERT INTO commerce.inventory VALUES (1, 1, 1), (2, 1, 4), (3, 2, 6);
                """)
            yield settings
        finally:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(ident))


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(backend_db, "DB_PATH", str(tmp_path / "catalog.sqlite"))
    monkeypatch.setattr(backend_db, "_SCHEMA_READY", False)
    monkeypatch.setattr(workspace_context, "MANAGED_UPLOAD_ROOT", tmp_path / "snapshots")
    for setter in ("set_uploaded_df", "set_semantic_model", "set_governance_state"):
        monkeypatch.setattr(postgres_workspace, setter, lambda *args: None)
    return app_client(tmp_path)
