"""Table-level Power Query capabilities, snapshot preparation, and dependency checks."""

from __future__ import annotations

from contextlib import closing
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
from typing import Any, Dict

import pandas as pd

from backend.db.backend_db import get_db_connection
from backend.repositories import saved_dataset_repository as saved_repo
from backend.repositories import semantic_model_repository
from backend.repositories.source_relationship_repository import list_relationships as list_persisted_relationships
from backend.repositories.source_workspace_repository import (
    get_source,
    get_source_private_locator,
    get_workspace,
)
from backend.services.dataset_context import load_datahub_dataset, safe_json_records
from backend.services.manual_cleaning_engine import ManualCleaningEngine
from backend.services.relationship_execution import MAX_EXECUTION_ROWS, MAX_ROW_EXPANSION_RATIO
from backend.services.semantic_model import extract_formula_columns, finalize_semantic_model
from backend.services.source_relationships import (
    SourceRelationshipError,
    evaluate_relationship_with_frames,
)
from backend.services.workspace_context import WorkspaceContextError


def parse_qualified_table_name(source: Dict[str, Any] | None) -> tuple[str | None, str]:
    """Split a PostgreSQL 'schema.table' source name into schema and local table parts."""
    name = str((source or {}).get("name") or "").strip()
    if (source or {}).get("source_kind") == "sql" and "." in name:
        schema_name, table_name = name.split(".", 1)
        if schema_name and table_name:
            return schema_name, table_name
    return None, name


def member_identity(member: Dict[str, Any], source: Dict[str, Any] | None) -> Dict[str, Any]:
    """Build the canonical qualified identity descriptor for a workspace member."""
    schema_name, table_name = parse_qualified_table_name(source)
    name = source["name"] if source else member["alias"]
    return {
        "source_id": member["source_id"],
        "name": name,
        "qualified_name": name,
        "schema_name": schema_name,
        "table_name": table_name or member["alias"],
        "alias": member["alias"],
        "role": member["role"],
        "source_kind": source["source_kind"] if source else None,
        "row_count": source["row_count"] if source else None,
        "column_count": source["column_count"] if source else None,
    }


def _source_file_readable(conn, source_id: str) -> bool:
    locator = get_source_private_locator(source_id, connection=conn)
    if not locator or not locator.get("path"):
        return False
    try:
        path = Path(str(locator["path"]).strip('"').strip("'"))
        return path.is_file()
    except (OSError, ValueError):
        return False


def _has_relationships(conn, workspace_id: str) -> bool:
    return (
        conn.execute(
            "SELECT 1 FROM workspace_relationships WHERE workspace_id = ? LIMIT 1",
            (workspace_id,),
        ).fetchone()
        is not None
    )


def _has_model(conn, workspace: Dict[str, Any]) -> bool:
    return (
        len(workspace.get("sources") or []) > 1
        or _has_relationships(conn, workspace["workspace_id"])
        or conn.execute(
            "SELECT 1 FROM workspace_business_objects WHERE workspace_id = ? LIMIT 1",
            (workspace["workspace_id"],),
        ).fetchone()
        is not None
    )


def _member_eligibility(
    conn,
    workspace: Dict[str, Any],
    member: Dict[str, Any],
    source: Dict[str, Any] | None,
    *,
    is_multi_table_or_linked: bool,
) -> tuple[bool, str | None, str | None]:
    """Determine whether one workspace member can be prepared in Power Query."""
    if source is None:
        return False, "source_not_found", "This source is no longer available in the catalog."
    if not _source_file_readable(conn, source["source_id"]):
        return False, "source_unavailable", "The stored snapshot file for this source is unavailable."
    readiness = source.get("governance_readiness")
    if isinstance(readiness, dict) and readiness.get("status") == "blocked":
        return False, "governance_blocked", "This source is blocked by dataset governance."
    if source.get("locator_kind") == "managed_file":
        if (source.get("column_count") or 0) <= 0:
            return False, "empty_source", "This table has no columns available for Power Query."
        if (source.get("row_count") or 0) <= 0:
            return False, "empty_source", "This table has no rows available for Power Query."

    if not is_multi_table_or_linked:
        return True, None, None

    is_managed_postgres_snapshot = (
        source.get("source_kind") == "sql" and source.get("locator_kind") == "managed_file"
    )
    if is_managed_postgres_snapshot:
        return True, None, None

    if workspace.get("workspace_kind") == "postgres":
        return (
            False,
            "preparation_source_unsupported",
            "Multi-table Power Query supports managed PostgreSQL table snapshots.",
        )
    return (
        False,
        "preparation_relationships_unsupported",
        "Refine requires a single-source dataset or a PostgreSQL snapshot model.",
    )


def build_workspace_capabilities(conn, workspace: Dict[str, Any]) -> Dict[str, Any]:
    """Compute the canonical Power Query and save capability contract for a workspace."""
    members = workspace.get("sources") or []
    has_relationships = _has_relationships(conn, workspace["workspace_id"])
    is_multi_table_or_linked = len(members) > 1 or has_relationships
    save_kind = "model" if _has_model(conn, workspace) else "source"

    refine_members = []
    for member in members:
        source = get_source(member["source_id"], connection=conn)
        eligible, code, reason = _member_eligibility(
            conn,
            workspace,
            member,
            source,
            is_multi_table_or_linked=is_multi_table_or_linked,
        )
        refine_members.append(
            {
                **member_identity(member, source),
                "eligible": eligible,
                "unavailable_code": code,
                "unavailable_reason": reason,
            }
        )

    has_eligible = any(item["eligible"] for item in refine_members)
    if has_eligible:
        unavailable_reason = None
    elif not refine_members:
        unavailable_reason = "Refine requires a dataset with at least one source."
    else:
        unavailable_reason = refine_members[0]["unavailable_reason"]

    return {
        "refine": has_eligible,
        "save_kind": save_kind,
        "refine_mode": "multi_table" if len(members) > 1 else "single_source",
        "refine_unavailable_reason": unavailable_reason,
        "refine_members": refine_members,
    }


def get_workspace_capabilities(workspace_id: str) -> Dict[str, Any] | None:
    """Resolve canonical capabilities using a fresh catalog connection."""
    with closing(get_db_connection()) as conn:
        workspace = get_workspace(workspace_id, connection=conn)
        if workspace is None:
            return None
        return build_workspace_capabilities(conn, workspace)


def serialize_preview_records(frame: pd.DataFrame, *, source_kind: str | None) -> list[Dict[str, Any]]:
    """Serialize bounded preview rows while preserving exact 64-bit SQL integer keys."""
    sample = frame.head(100)
    if source_kind == "sql":
        return safe_json_records(sample)
    return json.loads(sample.to_json(orient="records", date_format="iso"))


def prepare_snapshot_source(
    source: Dict[str, Any],
    steps: object,
    *,
    encode_result: bool = True,
) -> tuple[pd.DataFrame, bytes | None, int, pd.DataFrame]:
    """Apply an ordered Power Query recipe to the full stored snapshot.

    Returns ``(cleaned, encoded_bytes, input_row_count, original_frame)``.
    When ``steps`` is empty and ``encode_result`` is False (initial table read),
    the stored snapshot frame is returned directly without re-encoding.
    """
    engine = ManualCleaningEngine(strict_columns=True)
    if not isinstance(steps, list) or len(steps) > 100 or any(
        not isinstance(step, dict)
        or set(step) - {"type", "params"}
        or not isinstance(step.get("type"), str)
        or step.get("type") not in engine.registry
        or not isinstance(step.get("params", {}), dict)
        for step in steps
    ):
        raise WorkspaceContextError("invalid_cleaning_steps", "Supply at most 100 supported cleaning steps.")

    try:
        original = load_datahub_dataset(source["source_id"])["dataframe"]
    except Exception as exc:
        raise WorkspaceContextError(
            "source_unavailable",
            f"Source '{source['source_id']}' could not be loaded for preparation.",
        ) from exc

    if not steps and not encode_result:
        return original.copy(), None, len(original), original

    try:
        cleaned = engine.apply_steps(steps, original)
        double_precision = 15 if source.get("source_kind") == "sql" else 10
        encoded_text = cleaned.reset_index(drop=True).to_json(
            orient="table",
            date_format="iso",
            date_unit="ns",
            double_precision=double_precision,
            index=False,
        )
        round_tripped = pd.read_json(StringIO(encoded_text), orient="table")
    except Exception as exc:
        raise WorkspaceContextError(
            "cleaning_failed",
            "Unable to apply these steps to the governed source.",
        ) from exc
    return round_tripped, encoded_text.encode("utf-8"), len(original), original


def _coverage_snapshot(diagnostics: list[Dict[str, Any]]) -> Dict[str, Any] | None:
    profile = next(
        (
            item.get("evidence")
            for item in diagnostics
            if isinstance(item, dict) and item.get("code") == "relationship_key_profile"
        ),
        None,
    )
    if not isinstance(profile, dict):
        return None
    fields = (
        "matched_distinct_keys",
        "left_distinct_keys",
        "right_distinct_keys",
        "left_unmatched_key_count",
        "right_unmatched_key_count",
        "left_without_match_rows",
        "right_without_match_rows",
        "left_missing_rows",
        "right_missing_rows",
        "estimated_join_rows",
    )
    return {field: profile.get(field) for field in fields if field in profile}


def _relationship_label(
    relationship: Dict[str, Any],
    aliases: Dict[str, str],
    names: Dict[str, str],
) -> str:
    left_label = names.get(relationship["left_source_id"]) or aliases.get(relationship["left_source_id"]) or relationship["left_source_id"]
    right_label = names.get(relationship["right_source_id"]) or aliases.get(relationship["right_source_id"]) or relationship["right_source_id"]
    pairs = ", ".join(
        f"{pair['left_field']} = {pair['right_field']}" for pair in relationship.get("field_pairs") or []
    )
    return f"{left_label} -> {right_label} ({pairs})"


def _coverage_change_summary(
    before: Dict[str, Any] | None,
    after: Dict[str, Any] | None,
    relationship: Dict[str, Any],
    aliases: Dict[str, str],
) -> Dict[str, Any] | None:
    if before is None or after is None:
        return None
    tracked_keys = (
        "matched_distinct_keys",
        "left_unmatched_key_count",
        "right_unmatched_key_count",
        "left_without_match_rows",
        "right_without_match_rows",
        "left_missing_rows",
        "right_missing_rows",
    )
    changed = any(before.get(key) != after.get(key) for key in tracked_keys)
    summary = None
    if changed:
        left_alias = aliases.get(relationship["left_source_id"], "left")
        right_alias = aliases.get(relationship["right_source_id"], "right")
        summary = (
            f"Key coverage changed on {left_alias} -> {right_alias}: "
            f"matched keys {before.get('matched_distinct_keys')} -> {after.get('matched_distinct_keys')}, "
            f"unmatched {left_alias} keys {before.get('left_unmatched_key_count')} -> {after.get('left_unmatched_key_count')}, "
            f"unmatched {right_alias} keys {before.get('right_unmatched_key_count')} -> {after.get('right_unmatched_key_count')}."
        )
    return {"before": before, "after": after, "changed": changed, "summary": summary}


def _check_source_metrics(
    conn,
    workspace: Dict[str, Any],
    source: Dict[str, Any],
    cleaned_columns: set[str],
) -> list[Dict[str, Any]]:
    """Detect user-defined or saved semantic model metrics broken by removed/renamed columns."""
    impacts: list[Dict[str, Any]] = []
    source_id = source["source_id"]

    # 1. User-defined metrics stored on the source's semantic model.
    model = finalize_semantic_model(source.get("semantic_model"))
    for metric in model.get("metrics") or []:
        if metric.get("is_inferred"):
            continue
        expression = metric.get("expression") if isinstance(metric.get("expression"), dict) else {}
        expression_type = expression.get("type") or metric.get("definition_kind")
        referenced = set()
        if expression_type == "column_aggregation":
            column = expression.get("column") or metric.get("field")
            if column:
                referenced.add(str(column))
        elif expression_type == "derived_formula":
            referenced.update(extract_formula_columns(expression.get("formula") or ""))
        for filter_def in metric.get("filters") or expression.get("filters") or []:
            if isinstance(filter_def, dict) and filter_def.get("field"):
                referenced.add(str(filter_def.get("field")))
        missing = sorted(field for field in referenced if field not in cleaned_columns)
        if missing:
            metric_id = str(metric.get("id") or metric.get("metric_id") or metric.get("name") or "metric")
            metric_name = str(metric.get("label") or metric.get("name") or metric_id)
            impacts.append(
                {
                    "metric_id": metric_id,
                    "name": metric_name,
                    "source_id": source_id,
                    "origin": "source_semantic_model",
                    "status": "invalid",
                    "blocking": True,
                    "missing_fields": missing,
                    "message": (
                        f"Saved metric '{metric_name}' references missing field(s): {', '.join(missing)}."
                    ),
                }
            )

    # 2. Versioned semantic model revisions bound to this source or a saved dataset on this workspace.
    original_fields = [
        str(field.get("name"))
        for field in (source.get("schema") or [])
        if isinstance(field, dict) and field.get("name")
    ]
    field_id_to_name = {
        f"field_{sha256(json.dumps([source_id, name]).encode()).hexdigest()[:32]}": name
        for name in original_fields
    }
    dataset_ids = [source_id]
    for row in conn.execute(
        "SELECT dataset_id FROM saved_datasets WHERE workspace_id = ?",
        (workspace["workspace_id"],),
    ).fetchall():
        dataset_ids.append(row["dataset_id"])

    seen_models = set()
    for dataset_id in dict.fromkeys(dataset_ids):
        for summary in semantic_model_repository.list_models(conn, dataset_id):
            key = (dataset_id, summary["model_id"], summary["latest_revision"])
            if key in seen_models:
                continue
            seen_models.add(key)
            revision = semantic_model_repository.get_model(conn, dataset_id, summary["model_id"], None)
            if not revision:
                continue
            definition = revision.get("definition") or {}
            model_name = definition.get("name") or summary["model_id"]
            for metric in definition.get("metrics") or []:
                referenced_names = set()
                if metric.get("kind") == "column_aggregation":
                    col = field_id_to_name.get(metric.get("field_id"))
                    if col:
                        referenced_names.add(col)
                elif metric.get("kind") == "derived_formula":
                    for ref in extract_formula_columns(metric.get("formula") or ""):
                        col = field_id_to_name.get(ref)
                        if col:
                            referenced_names.add(col)
                missing = sorted(name for name in referenced_names if name not in cleaned_columns)
                if missing:
                    metric_id = str(metric.get("metric_id") or metric.get("name") or "metric")
                    metric_name = str(metric.get("name") or metric_id)
                    impacts.append(
                        {
                            "metric_id": metric_id,
                            "model_id": summary["model_id"],
                            "name": f"{model_name} / {metric_name}",
                            "source_id": source_id,
                            "origin": "semantic_model_revision",
                            "status": "invalid",
                            "blocking": True,
                            "missing_fields": missing,
                            "message": (
                                f"Saved metric '{metric_name}' in semantic model '{model_name}' "
                                f"references missing field(s): {', '.join(missing)}."
                            ),
                        }
                    )
    return impacts


def evaluate_refine_dependencies(
    workspace: Dict[str, Any],
    source: Dict[str, Any],
    cleaned: pd.DataFrame,
    *,
    original_frame: pd.DataFrame | None = None,
) -> tuple[Dict[str, Any], Dict[str, Dict[str, Any]]]:
    """Validate affected relationships, Business Objects, and saved metrics against transformed rows.

    Returns ``(dependency_impact, evaluated_relationships_by_id)`` without
    mutating any catalog, workspace, or relationship record.
    """
    workspace_id = workspace["workspace_id"]
    target_source_id = source["source_id"]
    cleaned_columns = {str(col) for col in cleaned.columns}

    with closing(get_db_connection()) as conn:
        members = workspace.get("sources") or []
        aliases = {member["source_id"]: member["alias"] for member in members}
        names = {}
        for member in members:
            member_source = get_source(member["source_id"], connection=conn)
            names[member["source_id"]] = member_source["name"] if member_source else member["alias"]
        objects = saved_repo.capture_objects(conn, workspace_id)
        metric_impacts = _check_source_metrics(conn, workspace, source, cleaned_columns)

    persisted_relationships = list_persisted_relationships(workspace_id)
    affected_relationships = [
        rel
        for rel in persisted_relationships
        if target_source_id in (rel["left_source_id"], rel["right_source_id"])
    ]

    # Pre-load untouched neighbor frames once so baseline and post-recipe checks stay fast.
    neighbor_frames: Dict[str, pd.DataFrame] = {}
    for rel in affected_relationships:
        for side_id in (rel["left_source_id"], rel["right_source_id"]):
            if side_id != target_source_id and side_id not in neighbor_frames:
                neighbor_frames[side_id] = load_datahub_dataset(side_id)["dataframe"]

    before_frames = {**neighbor_frames}
    if original_frame is not None:
        before_frames[target_source_id] = original_frame
    after_frames = {**neighbor_frames, target_source_id: cleaned}

    relationship_impacts: list[Dict[str, Any]] = []
    evaluated_by_id: Dict[str, Dict[str, Any]] = {}
    broken_relationship_ids: set[str] = set()
    warnings: list[str] = []
    errors: list[Dict[str, Any]] = []

    for rel in affected_relationships:
        rel_id = rel["relationship_id"]
        label = _relationship_label(rel, aliases, names)
        try:
            after_eval = evaluate_relationship_with_frames(rel, frame_cache=after_frames)
        except SourceRelationshipError as exc:
            after_eval = {
                "validation_state": "invalid",
                "diagnostics": [
                    {
                        "code": exc.code,
                        "severity": "error",
                        "message": str(exc),
                        "next_action": "Resolve the relationship dependency before applying.",
                    }
                ],
                "source_fingerprints": rel.get("source_fingerprints") or {},
            }
        evaluated_by_id[rel_id] = after_eval

        before_coverage = None
        if original_frame is not None:
            try:
                before_eval = evaluate_relationship_with_frames(rel, frame_cache=before_frames)
                before_coverage = _coverage_snapshot(before_eval["diagnostics"])
            except SourceRelationshipError:
                before_coverage = _coverage_snapshot(rel.get("diagnostics") or [])
        else:
            before_coverage = _coverage_snapshot(rel.get("diagnostics") or [])

        after_coverage = _coverage_snapshot(after_eval["diagnostics"])
        coverage_change = _coverage_change_summary(before_coverage, after_coverage, rel, aliases)

        error_diags = [
            item for item in after_eval["diagnostics"] if item.get("severity") == "error"
        ]
        error_codes = [item["code"] for item in error_diags]
        key_break_codes = {
            "relationship_field_missing",
            "relationship_type_mismatch",
            "declared_cardinality_mismatch",
        }
        is_blocking = False
        if rel["is_active"] or rel["is_confirmed"]:
            is_blocking = after_eval["validation_state"] != "valid"
        else:
            is_blocking = bool(key_break_codes & set(error_codes))

        # Also enforce the execution row-expansion ceiling for active legacy_merge links.
        if not is_blocking and rel["is_active"] and rel["execution_mode"] == "legacy_merge" and after_coverage:
            estimated_rows = after_coverage.get("estimated_join_rows")
            primary_frame = after_frames.get(workspace["primary_source_id"])
            primary_rows = len(primary_frame) if primary_frame is not None else max(len(cleaned), 1)
            if isinstance(estimated_rows, (int, float)) and (
                estimated_rows > MAX_EXECUTION_ROWS
                or (estimated_rows / max(primary_rows, 1)) > MAX_ROW_EXPANSION_RATIO
            ):
                is_blocking = True
                error_codes.append("row_expansion_limit_exceeded")
                error_diags.append(
                    {
                        "code": "row_expansion_limit_exceeded",
                        "severity": "error",
                        "message": "The transformed rows exceed the relationship execution row-expansion ceiling.",
                        "next_action": "Reduce duplicate keys or filter rows before applying.",
                    }
                )

        if is_blocking:
            broken_relationship_ids.add(rel_id)
            primary_msg = (
                error_diags[0]["message"]
                if error_diags
                else "Relationship validation failed after applying these steps."
            )
            errors.append(
                {
                    "kind": "relationship",
                    "id": rel_id,
                    "relationship_id": rel_id,
                    "name": label,
                    "code": error_codes[0] if error_codes else "relationship_invalid",
                    "blocking_codes": error_codes,
                    "message": f"Relationship {label} ({rel_id}): {primary_msg}",
                }
            )
        else:
            if coverage_change and coverage_change["changed"] and coverage_change["summary"]:
                warnings.append(coverage_change["summary"])
            for diag in after_eval["diagnostics"]:
                if diag.get("severity") == "warning":
                    warnings.append(f"{label}: {diag['message']}")

        relationship_impacts.append(
            {
                "relationship_id": rel_id,
                "label": label,
                "left_source_id": rel["left_source_id"],
                "right_source_id": rel["right_source_id"],
                "left_source_name": names.get(rel["left_source_id"]),
                "right_source_name": names.get(rel["right_source_id"]),
                "left_alias": aliases.get(rel["left_source_id"]),
                "right_alias": aliases.get(rel["right_source_id"]),
                "field_pairs": rel["field_pairs"],
                "cardinality": rel["cardinality"],
                "execution_mode": rel["execution_mode"],
                "is_active": rel["is_active"],
                "is_confirmed": rel["is_confirmed"],
                "status": "blocked" if is_blocking else after_eval["validation_state"],
                "blocking": is_blocking,
                "blocking_codes": error_codes,
                "messages": [item["message"] for item in error_diags],
                "diagnostics": after_eval["diagnostics"],
                "coverage_change": coverage_change,
            }
        )

    object_impacts: list[Dict[str, Any]] = []
    for obj in objects:
        obj_rel_ids = json.loads(obj["relationship_ids_json"])
        touches_target = obj["source_id"] == target_source_id
        broken_obj_rels = [rid for rid in obj_rel_ids if rid in broken_relationship_ids]
        missing_fields = []
        if touches_target:
            if obj["record_key_field"] not in cleaned_columns:
                missing_fields.append(obj["record_key_field"])
            if obj["display_field"] is not None and obj["display_field"] not in cleaned_columns:
                missing_fields.append(obj["display_field"])
        if not touches_target and not broken_obj_rels:
            continue
        is_blocking = bool(missing_fields or broken_obj_rels)
        if missing_fields:
            msg = (
                f"Business Object '{obj['display_name']}' ({obj['object_id']}) "
                f"references missing field(s): {', '.join(missing_fields)}."
            )
            code = "business_object_field_missing"
        elif broken_obj_rels:
            msg = (
                f"Business Object '{obj['display_name']}' ({obj['object_id']}) "
                f"depends on broken relationship(s): {', '.join(broken_obj_rels)}."
            )
            code = "business_object_relationship_broken"
        else:
            msg = f"Business Object '{obj['display_name']}' remains valid."
            code = None

        object_impacts.append(
            {
                "object_id": obj["object_id"],
                "display_name": obj["display_name"],
                "source_id": obj["source_id"],
                "relationship_ids": obj_rel_ids,
                "status": "invalid" if is_blocking else "valid",
                "blocking": is_blocking,
                "missing_fields": missing_fields,
                "broken_relationship_ids": broken_obj_rels,
                "message": msg,
            }
        )
        if is_blocking:
            errors.append(
                {
                    "kind": "business_object",
                    "id": obj["object_id"],
                    "object_id": obj["object_id"],
                    "name": obj["display_name"],
                    "code": code,
                    "missing_fields": missing_fields,
                    "message": msg,
                }
            )

    for metric in metric_impacts:
        errors.append(
            {
                "kind": "metric",
                "id": metric["metric_id"],
                "metric_id": metric["metric_id"],
                "name": metric["name"],
                "code": "metric_field_missing",
                "missing_fields": metric["missing_fields"],
                "message": metric["message"],
            }
        )

    blocking = bool(errors)
    status = "blocked" if blocking else ("warning" if warnings else "ok")
    impact = {
        "status": status,
        "blocking": blocking,
        "relationships": relationship_impacts,
        "business_objects": object_impacts,
        "metrics": metric_impacts,
        "warnings": list(dict.fromkeys(warnings)),
        "errors": errors,
    }
    return impact, evaluated_by_id
