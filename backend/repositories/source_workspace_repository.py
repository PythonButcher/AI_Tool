"""Durable source-catalog and analytical-workspace persistence.

This repository keeps SQL and private locator details out of route handlers.
`datahub_datasets` remains the canonical source table so existing Data Hub and
Decision Chat consumers continue resolving the same dataset identity.
"""

from __future__ import annotations

from contextlib import closing
import json
import sqlite3
from typing import Any, Dict, Iterable, Optional

from backend.db.backend_db import get_db_connection


CONTRACT_VERSION = "multi_source_workspace_v1"


class SourceWorkspaceRepositoryError(ValueError):
    """Raised when a source/workspace persistence invariant is violated."""

    def __init__(
        self,
        code: str,
        message: str,
        details: Optional[Dict[str, Any]] = None,
    ):
        super().__init__(message)
        self.code = code
        self.details = details or {}


def _load_json(value: Optional[str], fallback: Any) -> Any:
    """Deserialize a nullable JSON database value with a stable fallback."""
    if not value:
        return fallback
    return json.loads(value)


def _public_locator(locator_json: Optional[str], locator_kind: str) -> Dict[str, Any]:
    """Return only non-sensitive, server-managed locator metadata."""
    private_locator = _load_json(locator_json, {})
    return {
        "kind": locator_kind,
        "storage_key": private_locator.get("storage_key"),
        "file_name": private_locator.get("file_name"),
        "format": private_locator.get("format"),
    }


def serialize_source(row) -> Dict[str, Any]:
    """Convert one canonical catalog row to the public source contract."""
    return {
        "contract_version": CONTRACT_VERSION,
        "source_id": row["id"],
        "name": row["name"],
        "source_kind": row["source_kind"],
        "locator_kind": row["locator_kind"],
        "managed_locator": _public_locator(row["locator_json"], row["locator_kind"]),
        "content_fingerprint": row["content_fingerprint"],
        "schema_version": row["schema_version"],
        "schema": _load_json(row["schema_json"], []),
        "row_count": row["numRows"],
        "column_count": row["numCols"],
        "semantic_model": _load_json(row["semantic_model_json"], None),
        "governance_policy": _load_json(row["governance_policy_json"], None),
        "governance_readiness": _load_json(row["governance_readiness_json"], None),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _serialize_membership(row) -> Dict[str, Any]:
    """Convert a membership row without exposing private source storage."""
    return {
        "contract_version": CONTRACT_VERSION,
        "workspace_id": row["workspace_id"],
        "source_id": row["source_id"],
        "alias": row["alias"],
        "role": row["role"],
        "position": _load_json(row["position_json"], None),
        "added_at": row["added_at"],
    }


def _serialize_workspace(row, memberships: Iterable[Any]) -> Dict[str, Any]:
    """Build the durable workspace object and its ordered memberships."""
    serialized_memberships = [_serialize_membership(item) for item in memberships]
    return {
        "contract_version": CONTRACT_VERSION,
        "workspace_id": row["workspace_id"],
        "name": row["name"],
        "workspace_kind": row["workspace_kind"],
        "version": row["version"],
        "primary_source_id": row["primary_source_id"],
        "source_count": len(serialized_memberships),
        "sources": serialized_memberships,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _insert_source(conn, source: Dict[str, Any]) -> None:
    """Insert one canonical source using an existing transaction."""
    conn.execute(
        """
        INSERT INTO datahub_datasets (
            id, name, path, uploadedAt, numRows, numCols, schema_json,
            preview_json, semantic_model_json, governance_policy_json,
            governance_readiness_json, source_kind, locator_kind,
            locator_json, content_fingerprint, schema_version,
            created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            source["source_id"],
            source["name"],
            source["private_path"],
            source["created_at"],
            source["row_count"],
            source["column_count"],
            json.dumps(source["schema"]),
            json.dumps(source["preview"]),
            json.dumps(source["semantic_model"]),
            json.dumps(source["governance_policy"]),
            json.dumps(source["governance_readiness"]),
            source["source_kind"],
            source["locator_kind"],
            json.dumps(source["private_locator"]),
            source["content_fingerprint"],
            source["schema_version"],
            source["created_at"],
            source["updated_at"],
        ),
    )


def _insert_membership(conn, membership: Dict[str, Any]) -> None:
    """Insert one workspace membership using an existing transaction."""
    conn.execute(
        """
        INSERT INTO workspace_sources (
            workspace_id, source_id, alias, role, position_json, added_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            membership["workspace_id"],
            membership["source_id"],
            membership["alias"],
            membership["role"],
            json.dumps(membership.get("position")) if membership.get("position") is not None else None,
            membership["added_at"],
        ),
    )


def register_source_with_workspace(
    *,
    source: Dict[str, Any],
    workspace: Dict[str, Any],
    membership: Dict[str, Any],
    before_commit=None,
) -> tuple[Dict[str, Any], Dict[str, Any]]:
    """Atomically register one source and its initial one-source workspace."""
    sources, registered_workspace = register_sources_with_workspace(
        workspace=workspace, sources_and_memberships=[(source, membership)],
        before_commit=before_commit,
    )
    return sources[0], registered_workspace


def register_sources_with_workspace(
    *, workspace: Dict[str, Any], sources_and_memberships: list[tuple[Dict[str, Any], Dict[str, Any]]],
    before_commit=None,
) -> tuple[list[Dict[str, Any]], Dict[str, Any]]:
    """Publish all sources and their shared workspace in a single catalog transaction."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        for source, _ in sources_and_memberships:
            _insert_source(conn, source)
        conn.execute(
            """
            INSERT INTO data_workspaces (
                workspace_id, name, version, primary_source_id, created_at, updated_at, workspace_kind
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                workspace["workspace_id"],
                workspace["name"],
                workspace["version"],
                workspace["primary_source_id"],
                workspace["created_at"],
                workspace["updated_at"],
                workspace.get("workspace_kind", "general"),
            ),
        )
        for _, membership in sources_and_memberships:
            _insert_membership(conn, membership)
        registered_sources = [
            get_source(source["source_id"], connection=conn) for source, _ in sources_and_memberships
        ]
        registered_workspace = get_workspace(workspace["workspace_id"], connection=conn)
        if before_commit is not None:
            before_commit(conn, registered_sources[0], registered_workspace)
        conn.commit()
        return registered_sources, registered_workspace
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def register_derived_source(
    *,
    source: Dict[str, Any],
    on_transaction,
) -> Any:
    """Insert a derived catalog source and commit caller-owned workspace state atomically."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        _insert_source(conn, source)
        registered_source = get_source(source["source_id"], connection=conn)
        result = on_transaction(conn, registered_source)
        conn.commit()
        return result
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def list_sql_workspaces() -> list[Dict[str, Any]]:
    """Find saved PostgreSQL models even if preparation has replaced their primary source."""
    conn = get_db_connection()
    try:
        rows = conn.execute(
            """
            SELECT w.workspace_id, w.name, w.version, w.primary_source_id, w.updated_at,
                   COUNT(m.source_id) AS source_count
            FROM data_workspaces w
            JOIN workspace_sources m ON m.workspace_id = w.workspace_id
            LEFT JOIN dataset_activation_workspaces a ON a.workspace_id = w.workspace_id
            WHERE w.workspace_kind = 'postgres' AND w.postgres_model_deleted = 0 AND a.workspace_id IS NULL
            GROUP BY w.workspace_id
            ORDER BY w.updated_at DESC, w.workspace_id
            """
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def delete_saved_postgres_model(workspace_id: str) -> bool:
    """Delete the saved entry while retaining the working workspace and its data."""
    with closing(get_db_connection()) as conn, conn:
        return bool(conn.execute(
            """
            UPDATE data_workspaces SET postgres_model_deleted = 1
            WHERE workspace_id = ? AND workspace_kind = 'postgres'
              AND NOT EXISTS (
                  SELECT 1 FROM dataset_activation_workspaces a
                  WHERE a.workspace_id = data_workspaces.workspace_id
              )
            """,
            (workspace_id,),
        ).rowcount)


def list_sources() -> list[Dict[str, Any]]:
    """List public catalog identities without exposing private locators."""
    conn = get_db_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM datahub_datasets ORDER BY created_at, id"
        ).fetchall()
        return [serialize_source(row) for row in rows]
    finally:
        conn.close()


def _require_membership_write(
    conn,
    *,
    workspace_id: str,
    source_id: str,
    alias: str,
    expected_version: int,
    require_existing_source: bool = True,
) -> Optional[str]:
    """Validate the membership write and return the current primary source ID."""
    workspace = conn.execute(
        "SELECT version, primary_source_id FROM data_workspaces WHERE workspace_id = ?",
        (workspace_id,),
    ).fetchone()
    if workspace is None:
        raise SourceWorkspaceRepositoryError(
            "workspace_not_found", f"Workspace '{workspace_id}' was not found."
        )
    if require_existing_source and conn.execute(
        "SELECT 1 FROM datahub_datasets WHERE id = ?", (source_id,)
    ).fetchone() is None:
        raise SourceWorkspaceRepositoryError(
            "source_not_found", f"Source '{source_id}' was not found."
        )
    if conn.execute(
        "SELECT 1 FROM workspace_sources WHERE workspace_id = ? AND source_id = ?",
        (workspace_id, source_id),
    ).fetchone() is not None:
        raise SourceWorkspaceRepositoryError(
            "duplicate_workspace_membership",
            f"Source '{source_id}' is already a member of workspace '{workspace_id}'.",
        )
    if conn.execute(
        "SELECT 1 FROM workspace_sources WHERE workspace_id = ? AND alias = ?",
        (workspace_id, alias),
    ).fetchone() is not None:
        raise SourceWorkspaceRepositoryError(
            "workspace_alias_conflict",
            f"Alias '{alias}' is already used in workspace '{workspace_id}'.",
        )
    if workspace["version"] != expected_version:
        raise SourceWorkspaceRepositoryError(
            "workspace_version_conflict",
            f"Workspace '{workspace_id}' has changed; refresh it and retry.",
        )
    return workspace["primary_source_id"]


def _attach_workspace_membership(
    conn,
    *,
    workspace_id: str,
    source_id: str,
    alias: str,
    role: str,
    added_at: str,
    primary_source_id: Optional[str],
) -> None:
    """Attach a member and restore the primary source of an empty workspace."""
    _insert_membership(conn, {
        "workspace_id": workspace_id,
        "source_id": source_id,
        "alias": alias,
        "role": "primary" if primary_source_id is None else role,
        "position": None,
        "added_at": added_at,
    })
    if primary_source_id is None:
        conn.execute(
            "UPDATE data_workspaces SET primary_source_id = ? WHERE workspace_id = ?",
            (source_id, workspace_id),
        )


def _advance_workspace_version(
    conn, *, workspace_id: str, expected_version: int, updated_at: str
) -> None:
    """Advance a workspace exactly once with compare-and-swap semantics."""
    cursor = conn.execute(
        """
        UPDATE data_workspaces
        SET version = version + 1, updated_at = ?
        WHERE workspace_id = ? AND version = ?
        """,
        (updated_at, workspace_id, expected_version),
    )
    if cursor.rowcount != 1:
        raise SourceWorkspaceRepositoryError(
            "workspace_version_conflict",
            f"Workspace '{workspace_id}' has changed; refresh it and retry.",
        )


def attach_source_to_workspace(
    *,
    workspace_id: str,
    source_id: str,
    alias: str,
    role: str,
    expected_version: int,
    added_at: str,
) -> tuple[Dict[str, Any], Dict[str, Any]]:
    """Attach an existing source and advance the workspace in one transaction."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN")
        primary_source_id = _require_membership_write(
            conn,
            workspace_id=workspace_id,
            source_id=source_id,
            alias=alias,
            expected_version=expected_version,
        )
        _attach_workspace_membership(
            conn,
            workspace_id=workspace_id,
            source_id=source_id,
            alias=alias,
            role=role,
            added_at=added_at,
            primary_source_id=primary_source_id,
        )
        _advance_workspace_version(
            conn,
            workspace_id=workspace_id,
            expected_version=expected_version,
            updated_at=added_at,
        )
        result = (
            get_source(source_id, connection=conn),
            get_workspace(workspace_id, connection=conn),
        )
        conn.commit()
        return result
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise SourceWorkspaceRepositoryError(
            "workspace_membership_conflict",
            "The workspace membership could not be created because its identity conflicts.",
        ) from exc
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def update_workspace_source_position(
    *,
    workspace_id: str,
    source_id: str,
    position: Dict[str, Any],
    expected_version: int,
    updated_at: str,
) -> Dict[str, Any]:
    """Persist one membership position and advance the workspace atomically."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN")
        workspace = conn.execute(
            "SELECT version FROM data_workspaces WHERE workspace_id = ?",
            (workspace_id,),
        ).fetchone()
        if workspace is None:
            raise SourceWorkspaceRepositoryError(
                "workspace_not_found", f"Workspace '{workspace_id}' was not found."
            )
        membership = conn.execute(
            """
            SELECT 1 FROM workspace_sources
            WHERE workspace_id = ? AND source_id = ?
            """,
            (workspace_id, source_id),
        ).fetchone()
        if membership is None:
            raise SourceWorkspaceRepositoryError(
                "source_not_in_workspace",
                f"Source '{source_id}' is not a member of workspace '{workspace_id}'.",
            )
        if workspace["version"] != expected_version:
            raise SourceWorkspaceRepositoryError(
                "workspace_version_conflict",
                f"Workspace '{workspace_id}' has changed; refresh it and retry.",
            )

        conn.execute(
            """
            UPDATE workspace_sources
            SET position_json = ?
            WHERE workspace_id = ? AND source_id = ?
            """,
            (json.dumps(position), workspace_id, source_id),
        )
        _advance_workspace_version(
            conn,
            workspace_id=workspace_id,
            expected_version=expected_version,
            updated_at=updated_at,
        )
        conn.commit()
        return get_workspace(workspace_id, connection=conn)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def register_source_in_workspace(
    *,
    source: Dict[str, Any],
    workspace_id: str,
    alias: str,
    role: str,
    expected_version: int,
    added_at: str,
) -> tuple[Dict[str, Any], Dict[str, Any]]:
    """Register an upload and attach it to an existing workspace atomically."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN")
        # Validate the workspace version and alias before inserting the source.
        primary_source_id = _require_membership_write(
            conn,
            workspace_id=workspace_id,
            source_id=source["source_id"],
            alias=alias,
            expected_version=expected_version,
            require_existing_source=False,
        )
        _insert_source(conn, source)
        _attach_workspace_membership(
            conn,
            workspace_id=workspace_id,
            source_id=source["source_id"],
            alias=alias,
            role=role,
            added_at=added_at,
            primary_source_id=primary_source_id,
        )
        _advance_workspace_version(
            conn,
            workspace_id=workspace_id,
            expected_version=expected_version,
            updated_at=added_at,
        )
        result = (
            get_source(source["source_id"], connection=conn),
            get_workspace(workspace_id, connection=conn),
        )
        conn.commit()
        return result
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise SourceWorkspaceRepositoryError(
            "workspace_membership_conflict",
            "The workspace membership could not be created because its identity conflicts.",
        ) from exc
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_preparation_commit(preparation_id: str, workspace_id: str) -> Optional[Dict[str, Any]]:
    """Recover evidence committed atomically with a preparation data mutation."""
    conn = get_db_connection()
    try:
        row = conn.execute(
            "SELECT receipt_json FROM workspace_preparation_commits WHERE preparation_id = ? AND workspace_id = ?",
            (preparation_id, workspace_id),
        ).fetchone()
        return json.loads(row["receipt_json"]) if row else None
    finally:
        conn.close()


def replace_workspace_primary(*, source: Dict[str, Any], workspace_id: str,
                              expected_version: int, expected_source_id: str,
                              expected_fingerprint: str,
                              preparation_id: Optional[str] = None) -> tuple[Dict[str, Any], Dict[str, Any]]:
    """Commit a derived source without mutating catalog data shared elsewhere."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        workspace = get_workspace(workspace_id, connection=conn)
        if workspace is None:
            raise SourceWorkspaceRepositoryError("workspace_not_found", "Workspace not found.")
        if workspace["version"] != expected_version:
            raise SourceWorkspaceRepositoryError("workspace_version_conflict", "Reload the workspace version.")
        original = get_source(expected_source_id, connection=conn)
        if workspace["primary_source_id"] != expected_source_id or original is None:
            raise SourceWorkspaceRepositoryError("source_not_in_workspace", "Primary source identity changed.")
        if original["content_fingerprint"] != expected_fingerprint:
            raise SourceWorkspaceRepositoryError("source_version_conflict", "Source content changed.")
        # Reject even inactive edges: replacement must not strand a modeling draft.
        if conn.execute("SELECT 1 FROM workspace_relationships WHERE workspace_id = ? LIMIT 1", (workspace_id,)).fetchone():
            raise SourceWorkspaceRepositoryError("preparation_relationships_unsupported", "Relationship workspaces cannot be cleaned through this boundary.")
        _insert_source(conn, source)
        conn.execute("UPDATE workspace_sources SET source_id = ? WHERE workspace_id = ? AND source_id = ?",
                     (source["source_id"], workspace_id, expected_source_id))
        conn.execute("UPDATE data_workspaces SET primary_source_id = ? WHERE workspace_id = ?",
                     (source["source_id"], workspace_id))
        _advance_workspace_version(conn, workspace_id=workspace_id, expected_version=expected_version,
                                   updated_at=source["updated_at"])
        result = get_source(source["source_id"], connection=conn), get_workspace(workspace_id, connection=conn)
        if preparation_id:
            receipt = {
                "receipt_id": preparation_id, "workspace_id": workspace_id,
                "workspace_version": expected_version + 1, "base_workspace_version": expected_version,
                "base_source_id": expected_source_id, "source_id": source["source_id"],
                "content_fingerprint": source["content_fingerprint"], "schema_version": source["schema_version"],
                "schema": source["schema"], "row_count": source["row_count"], "committed_at": source["updated_at"],
            }
            conn.execute("INSERT INTO workspace_preparation_commits VALUES (?, ?, ?)",
                         (preparation_id, workspace_id, json.dumps(receipt, allow_nan=False)))
        conn.commit()
        return result
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_source(source_id: str, *, connection=None) -> Optional[Dict[str, Any]]:
    """Retrieve a source by stable identity using a fresh connection by default."""
    owns_connection = connection is None
    conn = connection or get_db_connection()
    try:
        row = conn.execute(
            "SELECT * FROM datahub_datasets WHERE id = ?",
            (source_id,),
        ).fetchone()
        return serialize_source(row) if row is not None else None
    finally:
        if owns_connection:
            conn.close()


def _promote_first_source(conn, workspace_id):
    replacement = conn.execute('''
        SELECT source_id FROM workspace_sources WHERE workspace_id = ? ORDER BY added_at, source_id LIMIT 1
    ''', (workspace_id,)).fetchone()
    if replacement is None:
        return
    replacement_id = replacement['source_id']
    conn.execute("UPDATE workspace_sources SET role = 'primary' WHERE workspace_id = ? AND source_id = ?", (workspace_id, replacement_id))
    conn.execute('UPDATE data_workspaces SET primary_source_id = ? WHERE workspace_id = ?', (replacement_id, workspace_id))


def delete_source(source_id: str, *, updated_at: str) -> bool:
    """Remove a catalog source and reconcile each affected workspace atomically."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        workspaces = conn.execute(
            """
            SELECT workspace_id, primary_source_id, version
            FROM data_workspaces
            WHERE primary_source_id = ?
               OR workspace_id IN (
                   SELECT workspace_id FROM workspace_sources WHERE source_id = ?
                   UNION
                   SELECT workspace_id FROM workspace_relationships
                   WHERE left_source_id = ? OR right_source_id = ?
               )
            """,
            (source_id, source_id, source_id, source_id),
        ).fetchall()

        # Foreign keys remove memberships and relationships and clear deleted primaries.
        cursor = conn.execute(
            "DELETE FROM datahub_datasets WHERE id = ?",
            (source_id,),
        )
        if cursor.rowcount == 0:
            conn.rollback()
            return False

        for workspace in workspaces:
            workspace_id = workspace["workspace_id"]
            if workspace["primary_source_id"] == source_id:
                _promote_first_source(conn, workspace_id)
            _advance_workspace_version(
                conn,
                workspace_id=workspace_id,
                expected_version=workspace["version"],
                updated_at=updated_at,
            )
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def delete_all_sources(*, updated_at: str) -> int:
    """Remove saved entries and registrations while retaining managed working data."""
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        workspaces = conn.execute(
            """
            SELECT workspace_id, primary_source_id, version FROM data_workspaces
            WHERE primary_source_id IN (SELECT id FROM datahub_datasets WHERE locator_kind <> 'managed_file')
               OR workspace_id IN (SELECT member.workspace_id FROM workspace_sources member
                                   JOIN datahub_datasets source ON source.id = member.source_id
                                   WHERE source.locator_kind <> 'managed_file')
            """,
        ).fetchall()
        deleted_count = conn.execute("DELETE FROM saved_datasets").rowcount
        deleted_count += conn.execute("DELETE FROM datahub_datasets WHERE locator_kind <> 'managed_file'").rowcount
        for workspace in workspaces:
            workspace_id = workspace['workspace_id']
            if workspace['primary_source_id'] is not None:
                current = conn.execute('SELECT primary_source_id FROM data_workspaces WHERE workspace_id = ?', (workspace_id,)).fetchone()
                if current['primary_source_id'] is None:
                    _promote_first_source(conn, workspace_id)
            _advance_workspace_version(conn, workspace_id=workspace_id, expected_version=workspace['version'], updated_at=updated_at)
        conn.commit()
        return deleted_count
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_source_private_locator(source_id: str, *, connection=None) -> Optional[Dict[str, Any]]:
    """Retrieve storage details for trusted backend services only."""
    owns_connection = connection is None
    conn = connection or get_db_connection()
    try:
        row = conn.execute(
            "SELECT path, locator_kind, locator_json FROM datahub_datasets WHERE id = ?",
            (source_id,),
        ).fetchone()
        if row is None:
            return None
        return {
            "path": row["path"],
            "locator_kind": row["locator_kind"],
            **_load_json(row["locator_json"], {}),
        }
    finally:
        if owns_connection:
            conn.close()


def get_workspace(workspace_id: str, *, connection=None, saved_postgres_only: bool = False) -> Optional[Dict[str, Any]]:
    """Retrieve one workspace with membership isolated by workspace ID."""
    owns_connection = connection is None
    conn = connection or get_db_connection()
    try:
        row = conn.execute(
            "SELECT * FROM data_workspaces WHERE workspace_id = ?",
            (workspace_id,),
        ).fetchone()
        if row is None:
            return None
        if saved_postgres_only:
            if row['workspace_kind'] != 'postgres' or row['postgres_model_deleted']:
                return None
            if conn.execute(
                "SELECT 1 FROM dataset_activation_workspaces WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone() is not None:
                return None
        memberships = conn.execute(
            """
            SELECT * FROM workspace_sources
            WHERE workspace_id = ?
            ORDER BY CASE role WHEN 'primary' THEN 0 ELSE 1 END, added_at, source_id
            """,
            (workspace_id,),
        ).fetchall()
        return _serialize_workspace(row, memberships)
    finally:
        if owns_connection:
            conn.close()


def require_workspace_sources(workspace_id: str, source_ids: Iterable[str]) -> Dict[str, Any]:
    """Validate that every selected source belongs to the requested workspace."""
    workspace = get_workspace(workspace_id)
    if workspace is None:
        raise SourceWorkspaceRepositoryError(
            "workspace_not_found", f"Workspace '{workspace_id}' was not found."
        )

    member_ids = {item["source_id"] for item in workspace["sources"]}
    for source_id in source_ids:
        if get_source(source_id) is None:
            raise SourceWorkspaceRepositoryError(
                "source_not_found", f"Source '{source_id}' was not found."
            )
        if source_id not in member_ids:
            raise SourceWorkspaceRepositoryError(
                "source_not_in_workspace",
                f"Source '{source_id}' is not a member of workspace '{workspace_id}'.",
            )
    return workspace
