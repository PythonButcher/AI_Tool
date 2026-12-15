"""One-source workspace registration and analysis-context resolution."""

from __future__ import annotations

from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
from copy import deepcopy
from hashlib import sha256
import math
from pathlib import Path
import re
from typing import Any, Dict, Iterable, Optional
from uuid import uuid4

import pandas as pd
from werkzeug.utils import secure_filename

from backend.repositories.source_workspace_repository import (
    CONTRACT_VERSION,
    SourceWorkspaceRepositoryError,
    attach_source_to_workspace,
    delete_all_sources,
    delete_source,
    get_source,
    get_source_private_locator,
    get_workspace,
    register_derived_source,
    register_source_with_workspace,
    register_source_in_workspace,
    register_sources_with_workspace,
    replace_workspace_primary,
    require_workspace_sources,
    update_workspace_source_position,
)


# This root is controlled by the server and can be patched to a temporary
# directory in tests. No request field can override it.
MANAGED_UPLOAD_ROOT = Path(__file__).resolve().parents[1] / "storage" / "managed_uploads"


class WorkspaceContextError(ValueError):
    """Stable service error suitable for API translation."""

    def __init__(
        self,
        code: str,
        message: str,
        details: Optional[Dict[str, Any]] = None,
    ):
        super().__init__(message)
        self.code = code
        self.details = details or {}


def _utc_now() -> str:
    """Return a portable, timezone-aware ISO-8601 timestamp."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _source_alias(filename: str) -> str:
    """Create a stable field namespace from a user-visible filename."""
    stem = Path(filename).stem.lower()
    alias = re.sub(r"[^a-z0-9]+", "_", stem).strip("_")
    return alias or "source"


def _membership_alias(alias: Optional[str], source_name: str) -> str:
    """Return a deterministic default or validate an explicit field namespace."""
    if alias is None:
        return _source_alias(source_name)
    if not isinstance(alias, str):
        raise WorkspaceContextError(
            "invalid_source_alias", "Alias must be a string field namespace."
        )
    normalized = alias.strip()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", normalized):
        raise WorkspaceContextError(
            "invalid_source_alias",
            "Alias must start with a letter and contain only letters, numbers, and underscores.",
        )
    return normalized


def _membership_role(role: Optional[str]) -> str:
    """Restrict added members so the primary source cannot change implicitly."""
    if role is not None and not isinstance(role, str):
        raise WorkspaceContextError(
            "invalid_workspace_role",
            "Added workspace source role must be 'lookup' or 'context'.",
        )
    normalized = (role or "lookup").strip().lower()
    if normalized not in {"lookup", "context"}:
        raise WorkspaceContextError(
            "invalid_workspace_role",
            "Added workspace sources must use role 'lookup' or 'context'.",
        )
    return normalized


def _workspace_version(version: Any) -> int:
    """Validate the required optimistic workspace version."""
    if isinstance(version, bool):
        raise WorkspaceContextError(
            "invalid_workspace_version", "Workspace version must be a positive integer."
        )
    try:
        normalized = int(version)
    except (TypeError, ValueError) as exc:
        raise WorkspaceContextError(
            "invalid_workspace_version", "Workspace version must be a positive integer."
        ) from exc
    if normalized < 1 or str(normalized) != str(version).strip():
        raise WorkspaceContextError(
            "invalid_workspace_version", "Workspace version must be a positive integer."
        )
    return normalized


def _workspace_position(position: Any) -> Dict[str, int | float]:
    """Validate an exact finite canvas coordinate without accepting booleans."""
    if not isinstance(position, dict) or set(position) != {"x", "y"}:
        raise WorkspaceContextError(
            "invalid_workspace_position",
            "Position must contain exactly finite numeric 'x' and 'y' coordinates.",
        )
    coordinates: Dict[str, int | float] = {}
    for axis in ("x", "y"):
        value = position[axis]
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise WorkspaceContextError(
                "invalid_workspace_position",
                "Position must contain exactly finite numeric 'x' and 'y' coordinates.",
            )
        try:
            finite = math.isfinite(value)
        except OverflowError:
            # Oversized JSON integers are numeric in Python but unusable coordinates.
            finite = False
        if not finite:
            raise WorkspaceContextError(
                "invalid_workspace_position",
                "Position must contain exactly finite numeric 'x' and 'y' coordinates.",
            )
        coordinates[axis] = value
    return coordinates


def dataframe_schema(dataframe: pd.DataFrame) -> list[Dict[str, Any]]:
    """Describe ordered fields without including any row values."""
    return [
        {
            "name": str(column),
            "position": position,
            "data_type": str(dataframe[column].dtype),
            "nullable": bool(dataframe[column].isna().any()),
        }
        for position, column in enumerate(dataframe.columns)
    ]


def build_analysis_context(
    workspace: Dict[str, Any],
    source_ids: Iterable[str],
    relationship_ids: Iterable[str] = (),
) -> Dict[str, Any]:
    """Build the canonical identity-only analysis boundary.

    Callers must supply identities resolved from persisted workspace and
    relationship truth. Rows, aliases, join fields, and lineage are excluded
    so every execution re-verifies the server records.
    """
    return {
        "contract_version": CONTRACT_VERSION,
        "workspace_id": workspace["workspace_id"],
        "workspace_version": workspace["version"],
        "primary_source_id": workspace["primary_source_id"],
        "source_ids": list(source_ids),
        "relationship_ids": list(relationship_ids),
    }


def _managed_source(*, filename, file_bytes, dataframe, semantic_model, governance_policy,
                    governance_readiness, preview, timestamp, source_kind="upload", schema_version=1,
                    name=None):
    """Allocate a managed-file locator and describe the corresponding catalog source."""
    source_id = f"src_{uuid4().hex}"
    safe_name = secure_filename(filename) or "dataset"
    suffix = ".table.json" if filename.endswith(".table.json") else Path(safe_name).suffix.lower()
    storage_key = f"{source_id}{suffix}"
    managed_root = MANAGED_UPLOAD_ROOT.resolve()
    managed_root.mkdir(parents=True, exist_ok=True)
    managed_path = (managed_root / storage_key).resolve()
    if managed_root not in managed_path.parents:
        raise WorkspaceContextError("managed_source_unavailable", "Unable to allocate managed source storage.")
    name = name or filename
    source_model = deepcopy(semantic_model)
    source_model.setdefault("dataset", {}).update(id=source_id, name=name)
    return managed_path, {
        "source_id": source_id,
        "name": name,
        "private_path": str(managed_path),
        "source_kind": source_kind,
        "locator_kind": "managed_file",
        "private_locator": {"storage_key": storage_key, "file_name": safe_name, "format": suffix.lstrip(".") or None},
        "content_fingerprint": f"sha256:{sha256(file_bytes).hexdigest()}",
        "schema_version": schema_version,
        "schema": dataframe_schema(dataframe),
        "row_count": int(dataframe.shape[0]),
        "column_count": int(dataframe.shape[1]),
        "preview": preview,
        "semantic_model": source_model,
        "governance_policy": governance_policy,
        "governance_readiness": governance_readiness,
        "created_at": timestamp,
        "updated_at": timestamp,
    }


def register_managed_postgres_workspace(*, name: str, snapshots: list[Dict[str, Any]]) -> Dict[str, Any]:
    """Save ordered snapshots with the primary first and roll back files on catalog failure."""
    workspace_id = f"ws_{uuid4().hex}"
    created = datetime.now(timezone.utc)
    timestamp = created.isoformat().replace("+00:00", "Z")
    aliases = set()
    records = []
    with ExitStack() as cleanup:
        for position, snapshot in enumerate(snapshots):
            base_alias = _source_alias(f'{snapshot["table"]}.table')
            alias = base_alias
            index = 2
            while alias in aliases:
                alias = f"{base_alias}_{index}"
                index += 1
            aliases.add(alias)
            path, source = _managed_source(
                filename=f'{snapshot["table"]}.table.json', name=snapshot["name"], timestamp=timestamp,
                source_kind="sql", file_bytes=snapshot["file_bytes"], dataframe=snapshot["dataframe"],
                semantic_model=snapshot["semantic_model"], governance_policy=snapshot["readiness"]["policy"],
                governance_readiness=snapshot["readiness"], preview=snapshot["preview"],
            )
            with path.open("xb") as managed_file:
                cleanup.callback(path.unlink, missing_ok=True)
                managed_file.write(snapshot["file_bytes"])
            # Membership reads sort by added_at. Keep the user's source order stable.
            added_at = (created + timedelta(microseconds=position)).isoformat().replace("+00:00", "Z")
            records.append((source, {
                "workspace_id": workspace_id, "source_id": source["source_id"], "alias": alias,
                "role": "lookup" if position else "primary", "added_at": added_at,
            }))
        workspace = {
            "workspace_id": workspace_id, "name": name, "version": 1, "workspace_kind": "postgres",
            "primary_source_id": records[0][0]["source_id"], "created_at": timestamp, "updated_at": timestamp,
        }
        # Bind constraint evidence to this import's source IDs. Two imports of
        # the same schema must never infer relationships across their snapshots.
        source_ids = {
            snapshot["table_key"]: source["source_id"]
            for snapshot, (source, _) in zip(snapshots, records)
            if "table_key" in snapshot
        }
        for snapshot, (source, _) in zip(snapshots, records):
            foreign_keys = [
                {
                    "constraint_name": foreign_key["constraint_name"],
                    "right_source_id": source_ids[foreign_key["referenced_table"]],
                    "field_pairs": foreign_key["field_pairs"],
                }
                for foreign_key in snapshot.get("foreign_keys", [])
            ]
            if foreign_keys:
                source["private_locator"]["postgres_foreign_keys"] = foreign_keys
        sources, workspace = register_sources_with_workspace(workspace=workspace, sources_and_memberships=records)
        cleanup.pop_all()
    return {"source": sources[0], "sources": sources, "workspace": workspace,
            "analysis_context": build_analysis_context(workspace, [workspace["primary_source_id"]])}


def register_managed_derived_source(
    *,
    file_bytes: bytes,
    filename: str,
    dataframe: pd.DataFrame,
    semantic_model: Dict[str, Any],
    governance_policy: Dict[str, Any],
    governance_readiness: Dict[str, Any],
    preview: list[Dict[str, Any]],
    source_kind: str = "upload",
    name: Optional[str] = None,
    schema_version: int = 1,
    postgres_foreign_keys: Optional[list[Dict[str, Any]]] = None,
    on_transaction,
) -> Any:
    """Persist derived snapshot bytes and commit a caller-supplied workspace transaction atomically."""
    timestamp = _utc_now()
    managed_path, source_record = _managed_source(
        filename=filename,
        file_bytes=file_bytes,
        dataframe=dataframe,
        semantic_model=semantic_model,
        governance_policy=governance_policy,
        governance_readiness=governance_readiness,
        preview=preview,
        timestamp=timestamp,
        source_kind=source_kind,
        schema_version=schema_version,
        name=name,
    )
    if postgres_foreign_keys:
        source_record["private_locator"]["postgres_foreign_keys"] = postgres_foreign_keys

    created_file = False
    try:
        with managed_path.open("xb") as managed_file:
            created_file = True
            managed_file.write(file_bytes)
        return register_derived_source(source=source_record, on_transaction=on_transaction)
    except SourceWorkspaceRepositoryError as exc:
        if created_file:
            managed_path.unlink(missing_ok=True)
        raise WorkspaceContextError(exc.code, str(exc)) from exc
    except Exception:
        if created_file:
            managed_path.unlink(missing_ok=True)
        raise


def register_managed_upload(
    *,
    file_bytes: bytes,
    filename: str,
    dataframe: pd.DataFrame,
    semantic_model: Dict[str, Any],
    governance_policy: Dict[str, Any],
    governance_readiness: Dict[str, Any],
    preview: list[Dict[str, Any]],
    workspace_id: Optional[str] = None,
    workspace_version: Any = None,
    alias: Optional[str] = None,
    role: Optional[str] = None,
    replace_source: Optional[Dict[str, Any]] = None,
    preparation_id: Optional[str] = None,
    before_commit=None,
) -> Dict[str, Any]:
    """Persist accepted bytes and atomically register the requested membership."""
    if before_commit is not None and workspace_id is not None:
        raise ValueError('The registration hook requires a new standalone source workspace.')
    if replace_source is not None and not workspace_id:
        raise WorkspaceContextError("workspace_not_found", "Source replacement requires an existing workspace.")
    target_workspace_id = workspace_id.strip() if workspace_id else None
    if workspace_id is not None and not target_workspace_id:
        raise WorkspaceContextError(
            "workspace_not_found", "A non-empty workspace ID is required."
        )
    if target_workspace_id:
        expected_version = _workspace_version(workspace_version)
        membership_role = _membership_role(role)
        membership_alias = _membership_alias(alias, filename)
    else:
        expected_version = None
        membership_role = "primary"
        membership_alias = _source_alias(filename)

    new_workspace_id = f"ws_{uuid4().hex}"
    timestamp = _utc_now()
    managed_path, source_record = _managed_source(
        filename=filename, file_bytes=file_bytes, dataframe=dataframe, semantic_model=semantic_model,
        governance_policy=governance_policy, governance_readiness=governance_readiness, preview=preview,
        timestamp=timestamp, schema_version=replace_source["schema_version"] + 1 if replace_source else 1,
    )
    source_id = source_record["source_id"]
    workspace_record = {
        "workspace_id": new_workspace_id,
        "name": f"{Path(filename).stem or 'Dataset'} workspace",
        "version": 1,
        "primary_source_id": source_id,
        "created_at": timestamp,
        "updated_at": timestamp,
    }
    membership_record = {
        "workspace_id": new_workspace_id,
        "source_id": source_id,
        "alias": membership_alias,
        "role": membership_role,
        "position": None,
        "added_at": timestamp,
    }

    created_file = False
    try:
        # Exclusive creation prevents an accidental overwrite even though the
        # storage key contains a random server-generated source identity.
        with managed_path.open("xb") as managed_file:
            created_file = True
            managed_file.write(file_bytes)
        if replace_source:
            source, workspace = replace_workspace_primary(
                source=source_record, workspace_id=target_workspace_id,
                expected_version=expected_version,
                expected_source_id=replace_source["source_id"],
                expected_fingerprint=replace_source["content_fingerprint"],
                preparation_id=preparation_id,
            )
        elif target_workspace_id:
            source, workspace = register_source_in_workspace(
                source=source_record,
                workspace_id=target_workspace_id,
                alias=membership_alias,
                role=membership_role,
                expected_version=expected_version,
                added_at=timestamp,
            )
        else:
            source, workspace = register_source_with_workspace(
                source=source_record,
                workspace=workspace_record,
                membership=membership_record,
                before_commit=before_commit,
            )
    except SourceWorkspaceRepositoryError as exc:
        if created_file:
            managed_path.unlink(missing_ok=True)
        raise WorkspaceContextError(exc.code, str(exc)) from exc
    except Exception:
        if created_file:
            managed_path.unlink(missing_ok=True)
        raise

    return {
        "source": source,
        "workspace": workspace,
        "analysis_context": build_analysis_context(
            workspace, [workspace["primary_source_id"]]
        ),
    }


def add_source_to_workspace(
    *,
    workspace_id: str,
    source_id: Any,
    version: Any,
    alias: Optional[str] = None,
    role: Optional[str] = None,
) -> Dict[str, Any]:
    """Attach an existing catalog source using optimistic workspace versioning."""
    if not isinstance(source_id, str) or not source_id.strip():
        raise WorkspaceContextError("source_not_found", "A non-empty source ID is required.")
    source_id = source_id.strip()
    source = get_source(source_id)
    if source is None:
        raise WorkspaceContextError(
            "source_not_found", f"Source '{source_id}' was not found."
        )
    timestamp = _utc_now()
    try:
        source, workspace = attach_source_to_workspace(
            workspace_id=workspace_id,
            source_id=source_id,
            alias=_membership_alias(alias, source["name"]),
            role=_membership_role(role),
            expected_version=_workspace_version(version),
            added_at=timestamp,
        )
    except SourceWorkspaceRepositoryError as exc:
        raise WorkspaceContextError(exc.code, str(exc)) from exc
    return {
        "source": source,
        "workspace": workspace,
        "analysis_context": build_analysis_context(
            workspace, [workspace["primary_source_id"]]
        ),
    }


def update_source_position(
    *,
    workspace_id: str,
    source_id: Any,
    version: Any,
    position: Any,
) -> Dict[str, Any]:
    """Save presentation-only membership coordinates with optimistic versioning."""
    if not isinstance(source_id, str) or not source_id.strip():
        raise WorkspaceContextError(
            "source_not_in_workspace", "A non-empty workspace source ID is required."
        )
    try:
        workspace = update_workspace_source_position(
            workspace_id=workspace_id,
            source_id=source_id.strip(),
            position=_workspace_position(position),
            expected_version=_workspace_version(version),
            updated_at=_utc_now(),
        )
    except SourceWorkspaceRepositoryError as exc:
        raise WorkspaceContextError(exc.code, str(exc)) from exc
    return {"workspace": workspace}


def delete_catalog_source(source_id: Any) -> bool:
    """Remove a source from Data Hub and the workspaces that use it."""
    normalized_source_id = str(source_id or "").strip()
    if not normalized_source_id:
        raise WorkspaceContextError(
            "source_not_found",
            "A non-empty source ID is required.",
        )
    try:
        return delete_source(normalized_source_id, updated_at=_utc_now())
    except SourceWorkspaceRepositoryError as exc:
        raise WorkspaceContextError(
            exc.code,
            str(exc),
            exc.details,
        ) from exc


def delete_all_catalog_sources() -> int:
    """Remove every saved dataset from Data Hub and its workspaces."""
    return delete_all_sources(updated_at=_utc_now())


def resolve_analysis_context(
    workspace_id: str,
    source_ids: Optional[Iterable[str]] = None,
    *,
    require_managed_files: bool = True,
) -> Dict[str, Any]:
    """Resolve a durable workspace while enforcing membership and availability."""
    workspace = get_workspace(workspace_id)
    if workspace is None:
        raise WorkspaceContextError(
            "workspace_not_found", f"Workspace '{workspace_id}' was not found."
        )

    selected_ids = list(source_ids) if source_ids is not None else [workspace["primary_source_id"]]
    if not selected_ids or any(not source_id for source_id in selected_ids):
        raise WorkspaceContextError(
            "source_not_in_workspace", "At least one workspace source must be selected."
        )

    try:
        workspace = require_workspace_sources(workspace_id, selected_ids)
    except SourceWorkspaceRepositoryError as exc:
        raise WorkspaceContextError(exc.code, str(exc)) from exc

    sources = []
    for source_id in selected_ids:
        source = get_source(source_id)
        if source is None:
            raise WorkspaceContextError(
                "source_not_found", f"Source '{source_id}' was not found."
            )
        if require_managed_files and source["locator_kind"] == "managed_file":
            locator = get_source_private_locator(source_id)
            path = Path(locator["path"]) if locator and locator.get("path") else None
            if path is None or not path.is_file():
                raise WorkspaceContextError(
                    "managed_source_unavailable",
                    f"Managed storage for source '{source_id}' is unavailable.",
                )
        sources.append(source)

    return {
        "workspace": workspace,
        "sources": sources,
        "analysis_context": build_analysis_context(workspace, selected_ids),
    }
