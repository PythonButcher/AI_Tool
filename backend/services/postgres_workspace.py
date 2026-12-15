"""Discover PostgreSQL data and publish selected projections as governed snapshots."""

from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from io import StringIO
import json
import math

import pandas as pd
import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from backend.repositories.source_workspace_repository import delete_saved_postgres_model, get_source, get_workspace
from backend.services.data_catalog_lineage import evaluate_dataset_readiness, is_blocked
from backend.services.dataset_context import load_datahub_dataset, safe_json_records
from backend.services.primary_table_inference import ModelLink, ModelTable, qualified, recommend_primary_table
from backend.services.semantic_model import infer_semantic_model_from_dataframe
from backend.services.workspace_context import build_analysis_context, register_managed_postgres_workspace
from backend.services.workspace_preparation import get_workspace_capabilities
from backend.utils.global_state import set_governance_state, set_semantic_model, set_uploaded_df


MAX_TABLES = 12
MAX_COLUMNS = 100
MAX_ROWS = 50_000
MAX_CELLS = 1_000_000
MAX_BYTES = 32 * 1024 * 1024


class PostgresWorkspaceError(ValueError):
    def __init__(self, code, message, status=400, readiness=None, *, recommendation=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.readiness = readiness
        self.recommendation = recommendation


def _invalid(message):
    return PostgresWorkspaceError("invalid_postgres_request", message)


def _over_budget():
    return PostgresWorkspaceError(
        "postgres_snapshot_limit", "Selection exceeds the snapshot budget. Choose fewer tables or columns, or import a smaller database view.", 422,
    )


def _connection_config(config, *, default_database=None):
    if not isinstance(config, dict):
        raise _invalid("Supply PostgreSQL connection settings.")
    host, user = config.get("host"), config.get("user")
    database = config.get("dbname") or default_database
    password = config.get("password", "")
    sslmode = config.get("sslmode", "prefer")
    if not all(isinstance(value, str) and value.strip() for value in (host, user, database)):
        raise _invalid("Supply a host, user and database name.")
    if any(char in host for char in ("/", "\\", ",")) or not isinstance(password, str):
        raise _invalid("Supply a single PostgreSQL host and a valid password value.")
    if sslmode not in ("prefer", "require", "verify-full", "disable"):
        raise _invalid("Choose a supported PostgreSQL SSL mode.")
    port = config.get("port")
    if port is None or port == "":
        port = 5432
    if not str(port).isascii() or not str(port).isdigit() or len(str(port)) > 5 or not 1 <= int(port) <= 65535:
        raise _invalid("Port must be between 1 and 65535.")
    return {"host": host.strip(), "port": int(port), "dbname": database, "user": user,
            "password": password, "sslmode": sslmode, "connect_timeout": 5}


@contextmanager
def _reader(config):
    try:
        connection = psycopg.connect(**config, row_factory=dict_row)
    except (psycopg.Error, ValueError) as exc:
        raise PostgresWorkspaceError("postgres_connect_failed", "Could not connect to PostgreSQL. Check the host, database, credentials and SSL settings.", 502) from exc
    try:
        with connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            connection.execute("SET LOCAL statement_timeout = '15s'")
            connection.execute("SET LOCAL lock_timeout = '3s'")
            connection.execute("SET LOCAL TIME ZONE 'UTC'")
            yield connection
    except psycopg.errors.InsufficientPrivilege as exc:
        raise PostgresWorkspaceError("postgres_access_denied", "The PostgreSQL user lacks read access to the selection.", 403) from exc
    except psycopg.Error as exc:
        raise PostgresWorkspaceError("postgres_read_failed", "PostgreSQL could not read the selection. Refresh the database schema and check connectivity and permissions.", 502) from exc


def discover_databases(settings):
    config = _connection_config(settings, default_database="postgres")
    with _reader(config) as connection:
        rows = connection.execute(
            """SELECT datname AS name FROM pg_catalog.pg_database
               WHERE datallowconn AND NOT datistemplate
                 AND pg_catalog.has_database_privilege(oid, 'CONNECT')
               ORDER BY datname"""
        ).fetchall()
    return {"databases": [row["name"] for row in rows]}


def _readable_tables(connection, selection=None):
    clause = sql.SQL("")
    params = None
    if selection:
        clause = sql.SQL("AND (n.nspname, c.relname) IN ({})").format(
            sql.SQL(", ").join(sql.SQL("(%s, %s)") for _ in selection)
        )
        params = [name for key in selection for name in key]
    columns = connection.execute(sql.SQL(
        """SELECT n.nspname AS schema, c.relname AS table, a.attname AS name,
                  pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
           WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped
             AND n.nspname <> 'information_schema' AND left(n.nspname, 3) <> 'pg_'
             AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
             AND pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT')
             {}
           ORDER BY n.nspname, c.relname, a.attnum
           LIMIT 10001"""
    ).format(clause), params).fetchall()
    if len(columns) > 10_000:
        raise PostgresWorkspaceError("postgres_schema_limit", "This database exposes over 10,000 columns. Connect with a role that can read a narrower schema.", 422)
    tables = {}
    for column in columns:
        key = (column["schema"], column["table"])
        tables.setdefault(key, []).append({"name": column["name"], "data_type": column["data_type"]})
    return tables


def discover_tables(settings):
    config = _connection_config(settings)
    with _reader(config) as connection:
        tables = _readable_tables(connection)
    return {"database": config["dbname"], "tables": [
        {"schema": schema, "table": table, "columns": columns}
        for (schema, table), columns in tables.items()
    ], "limits": {"tables": MAX_TABLES, "columns_per_table": MAX_COLUMNS, "rows": MAX_ROWS,
                  "cells": MAX_CELLS, "bytes": MAX_BYTES}}


def _selected_foreign_keys(connection, tables):
    """Read ordered foreign key pairs between readable columns of selected tables."""
    selected_tables = sql.SQL(", ").join(sql.SQL("(%s, %s)") for _ in tables)
    rows = connection.execute(sql.SQL(
        """SELECT fk.conname AS name, fk.convalidated AS validated,
                  ln.nspname AS left_schema, lt.relname AS left_table,
                  rn.nspname AS right_schema, rt.relname AS right_table,
                  array_agg(lc.attname ORDER BY key.position) AS left_fields,
                  array_agg(rc.attname ORDER BY key.position) AS right_fields
           FROM pg_catalog.pg_constraint fk
           JOIN pg_catalog.pg_class lt ON lt.oid = fk.conrelid
           JOIN pg_catalog.pg_namespace ln ON ln.oid = lt.relnamespace
           JOIN pg_catalog.pg_class rt ON rt.oid = fk.confrelid
           JOIN pg_catalog.pg_namespace rn ON rn.oid = rt.relnamespace
           CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey)
                WITH ORDINALITY AS key(left_column, right_column, position)
           JOIN pg_catalog.pg_attribute lc ON lc.attrelid = lt.oid AND lc.attnum = key.left_column
           JOIN pg_catalog.pg_attribute rc ON rc.attrelid = rt.oid AND rc.attnum = key.right_column
           WHERE fk.contype = 'f' AND fk.conparentid = 0 AND (ln.nspname, lt.relname) IN ({})
           GROUP BY fk.oid, fk.conname, fk.convalidated, ln.nspname, lt.relname, rn.nspname, rt.relname
           HAVING bool_and(pg_catalog.has_column_privilege(fk.conrelid, key.left_column, 'SELECT')
                       AND pg_catalog.has_column_privilege(fk.confrelid, key.right_column, 'SELECT'))
           ORDER BY ln.nspname, lt.relname, fk.conname"""
    ).format(selected_tables), [name for table in tables for name in table]).fetchall()
    foreign_keys = {table: [] for table in tables}
    for row in rows:
        left = row["left_schema"], row["left_table"]
        right = row["right_schema"], row["right_table"]
        if left == right or right not in foreign_keys:
            continue
        foreign_keys[left].append({
            "constraint_name": row["name"],
            "referenced_table": right,
            "validated": row["validated"],
            "field_pairs": [
                {"left_field": local, "right_field": remote}
                for local, remote in zip(row["left_fields"], row["right_fields"])
            ],
        })
    return foreign_keys


def _selected_identity_keys(connection, tables):
    """Read complete primary and unique constraints on readable columns."""
    selected = sql.SQL(", ").join(sql.SQL("(%s, %s)") for _ in tables)
    rows = connection.execute(sql.SQL(
        """SELECT n.nspname AS schema, c.relname AS table, k.contype AS kind,
                  array_agg(a.attname ORDER BY key.position) AS fields
           FROM pg_catalog.pg_constraint k
           JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           CROSS JOIN LATERAL unnest(k.conkey) WITH ORDINALITY AS key(column_id, position)
           JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = key.column_id
           WHERE k.contype IN ('p', 'u') AND (n.nspname, c.relname) IN ({})
           GROUP BY k.oid, n.nspname, c.relname, k.contype
           HAVING bool_and(pg_catalog.has_column_privilege(k.conrelid, key.column_id, 'SELECT'))
           ORDER BY n.nspname, c.relname, k.contype, fields"""
    ).format(selected), [name for table in tables for name in table]).fetchall()
    primary, unique = {}, {}
    for row in rows:
        identity = row["schema"], row["table"]
        fields = tuple(row["fields"])
        if row["kind"] == "p":
            primary[identity] = fields
        else:
            unique.setdefault(identity, []).append(fields)
    return primary, unique


def _table_key(value):
    if not isinstance(value, dict):
        raise _invalid("Identify each selected table by schema and table name.")
    schema, table = value.get("schema"), value.get("table")
    if not all(isinstance(name, str) and name and len(name) <= 255 for name in (schema, table)):
        raise _invalid("Identify each selected table by schema and table name.")
    return schema, table


def _parse_selection(payload):
    if not isinstance(payload, dict):
        raise _invalid("Supply connection settings and a workspace selection.")
    name = payload.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
        raise _invalid("Workspace name must contain 1 to 100 characters.")
    tables = payload.get("tables")
    if not isinstance(tables, list) or not 1 <= len(tables) <= MAX_TABLES:
        raise _invalid(f"Choose between 1 and {MAX_TABLES} tables.")
    selected = {}
    for item in tables:
        key = _table_key(item)
        if key in selected:
            raise _invalid("Select each table only once.")
        columns = item.get("columns")
        if columns is not None and (
            not isinstance(columns, list) or not 1 <= len(columns) <= MAX_COLUMNS
            or any(not isinstance(column, str) or not 1 <= len(column) <= 255 for column in columns)
            or len(set(columns)) != len(columns)
        ):
            raise _invalid(f"Choose between 1 and {MAX_COLUMNS} distinct columns or use all columns.")
        selected[key] = columns
    mode = payload.get("primary_mode", "legacy")
    if "primary_mode" in payload and mode not in ("auto", "manual"):
        raise _invalid("Primary mode must be auto or manual.")
    primary_override = None
    if mode == "manual" and "primary" not in payload:
        raise _invalid("Choose a primary table for manual mode.")
    if "primary" in payload:
        primary = _table_key(payload["primary"])
        if primary not in selected:
            raise _invalid("Choose the primary table from the selected tables.")
        # The existing picker echoes the first selection even in automatic mode.
        if mode == "manual" or (mode == "legacy" and primary != next(iter(selected))):
            primary_override = primary
    return name.strip(), selected, primary_override


def _normalize_value(value):
    if value is None or isinstance(value, (str, bool, int, datetime)):
        return value
    if isinstance(value, date):
        return datetime.combine(value, datetime.min.time())
    if isinstance(value, (float, Decimal)):
        numeric = float(value)
        # The platform analyzes numeric fields as double precision. Refuse an
        # exact PostgreSQL decimal when that would silently change a join key.
        if math.isfinite(numeric) and (not isinstance(value, Decimal) or Decimal(format(numeric, ".15g")) == value):
            return numeric
        raise PostgresWorkspaceError("postgres_snapshot_type", "A numeric value exceeds snapshot precision. Use a PostgreSQL view to round the value or cast exact keys to text.", 422)
    if isinstance(value, (list, dict)):
        return json.dumps(value, default=str, ensure_ascii=False)
    if isinstance(value, bytes):
        return value.hex()
    return str(value)


def _frame(rows, columns):
    data = {}
    for column in columns:
        values = [row[column] for row in rows]
        example = next((value for value in values if value is not None), None)
        # Nullable integer keys must retain their exact values across storage.
        if type(example) is int:
            data[column] = pd.array(values, dtype="Int64")
        elif type(example) is bool:
            data[column] = pd.array(values, dtype="boolean")
        else:
            data[column] = values
    return pd.DataFrame(data)


def _snapshot(connection, table, columns, remaining_rows, remaining_bytes):
    name = ".".join(table)
    projection = sql.SQL(", ").join(map(sql.Identifier, columns))
    query = sql.SQL("SELECT {} FROM {} LIMIT %s").format(projection, sql.Identifier(*table))
    rows = []
    measured_bytes = 0
    with connection.cursor(name="ai_tool_snapshot") as cursor:
        cursor.itersize = 256
        cursor.execute(query, (remaining_rows + 1,))
        for row in cursor:
            if len(rows) == remaining_rows:
                raise _over_budget()
            record = {key: _normalize_value(value) for key, value in row.items()}
            measured_bytes += sum(len(value.encode("utf-8")) for value in record.values() if isinstance(value, str))
            if measured_bytes > remaining_bytes:
                raise _over_budget()
            rows.append(record)
    try:
        frame = _frame(rows, columns)
        encoded = frame.to_json(orient="table", index=False, date_format="iso", date_unit="ns", double_precision=15)
        frame = pd.read_json(StringIO(encoded), orient="table")
    except (ValueError, TypeError, OverflowError) as exc:
        raise PostgresWorkspaceError("postgres_snapshot_type", "Selected values could not be stored. Use a PostgreSQL view to normalize the column types.", 422) from exc
    data = encoded.encode("utf-8")
    if len(data) > remaining_bytes:
        raise _over_budget()
    readiness = evaluate_dataset_readiness(frame, None, operation="postgres_snapshot")
    if is_blocked(readiness):
        raise PostgresWorkspaceError("postgres_snapshot_blocked", f"The selection from {name} is blocked by dataset readiness.", 422, readiness)
    return {"table": table[1], "name": name, "dataframe": frame, "file_bytes": data,
            "readiness": readiness, "preview": safe_json_records(frame.head()),
            "semantic_model": infer_semantic_model_from_dataframe(frame, dataset_name=table[1], source="postgres_snapshot")}


def import_workspace(payload):
    name, selections, primary_override = _parse_selection(payload)
    config = _connection_config(payload.get("connection"))
    remaining_rows, remaining_cells, remaining_bytes = MAX_ROWS, MAX_CELLS, MAX_BYTES
    snapshots = []
    with _reader(config) as connection:
        readable = _readable_tables(connection, selections)
        projections = {}
        for table, projected in selections.items():
            available = [item["name"] for item in readable.get(table, [])]
            columns = available if projected is None else projected
            if not columns or not set(columns).issubset(available):
                raise PostgresWorkspaceError("postgres_selection_unavailable", "A selected table or column is unavailable. Reload the table list and check permissions.", 422)
            if len(columns) > MAX_COLUMNS:
                raise _over_budget()
            snapshot = _snapshot(connection, table, columns, min(remaining_rows, remaining_cells // len(columns)), remaining_bytes)
            snapshot["table_key"] = table
            snapshots.append(snapshot)
            projections[table] = set(columns)
            count = len(snapshot["dataframe"])
            remaining_rows -= count
            remaining_cells -= count * len(columns)
            remaining_bytes -= len(snapshot["file_bytes"])
        foreign_keys = _selected_foreign_keys(connection, selections) if len(projections) > 1 else {}
        primary_keys, unique_keys = _selected_identity_keys(connection, selections)
        for snapshot in snapshots:
            table = snapshot["table_key"]
            snapshot["foreign_keys"] = [
                key for key in foreign_keys.get(table, [])
                if all(pair["left_field"] in projections[table]
                       and pair["right_field"] in projections[key["referenced_table"]]
                       for pair in key["field_pairs"])
            ]
    tables = [ModelTable(snapshot["table_key"], snapshot["dataframe"],
                         primary_keys.get(snapshot["table_key"], ()), tuple(unique_keys.get(snapshot["table_key"], ())))
              for snapshot in snapshots]
    links = [
        ModelLink(table, constraint["referenced_table"],
                  tuple(pair["left_field"] for pair in constraint["field_pairs"]),
                  tuple(pair["right_field"] for pair in constraint["field_pairs"]), constraint["validated"])
        for table, constraints in foreign_keys.items() for constraint in constraints
    ]
    recommendation = recommend_primary_table(tables, links)
    recommended = recommendation["recommended_table"]
    if primary_override is None and recommended is None:
        raise PostgresWorkspaceError("postgres_primary_choice_required", "Choose the table whose rows represent your model.",
                                     409, recommendation=recommendation)
    primary_table = primary_override or _table_key(recommended)
    primary = next(snapshot for snapshot in snapshots if snapshot["table_key"] == primary_table)
    ordered = [primary, *(snapshot for snapshot in snapshots if snapshot is not primary)]
    registered = register_managed_postgres_workspace(name=name, snapshots=ordered)
    return _activate({**registered, "primary_recommendation": recommendation,
                      "model_primary_table": qualified(primary_table)}, primary["dataframe"], primary["readiness"])


def _saved_model_not_found():
    return PostgresWorkspaceError("postgres_workspace_not_found", "Saved PostgreSQL workspace was not found.", 404)


def delete_workspace(workspace_id: str) -> None:
    if not delete_saved_postgres_model(workspace_id):
        raise _saved_model_not_found()


def open_workspace(workspace_id):
    workspace = get_workspace(workspace_id, saved_postgres_only=True)
    source = get_source(workspace["primary_source_id"]) if workspace else None
    if source is None:
        raise _saved_model_not_found()
    try:
        bundle = load_datahub_dataset(source["source_id"])
    except (OSError, ValueError) as exc:
        raise PostgresWorkspaceError("postgres_snapshot_unavailable", "The saved primary snapshot could not be loaded.", 409) from exc
    frame = bundle["dataframe"]
    readiness = evaluate_dataset_readiness(frame, bundle["governance_policy"], operation="postgres_snapshot_open")
    if is_blocked(readiness):
        raise PostgresWorkspaceError("postgres_snapshot_blocked", "Dataset readiness blocked the saved primary snapshot.", 422, readiness)
    sources = [get_source(member["source_id"]) for member in workspace["sources"]]
    return _activate({"workspace": workspace, "source": source, "sources": sources,
                      "analysis_context": build_analysis_context(workspace, [source["source_id"]])}, frame, readiness)


def _activate(envelope, frame, readiness):
    model = envelope["source"]["semantic_model"]
    set_uploaded_df(frame)
    set_governance_state(readiness["policy"], readiness)
    set_semantic_model(model)
    capabilities = get_workspace_capabilities(envelope["workspace"]["workspace_id"])
    return {**envelope, "data_preview": safe_json_records(frame.head()), "full_data": safe_json_records(frame),
            "semantic_model": model, "governance_readiness": readiness, "capabilities": capabilities}
