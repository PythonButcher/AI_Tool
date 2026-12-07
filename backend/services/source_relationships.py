"""Profiling and trust validation for governed workspace relationships.

The service reads source data only to produce diagnostics. It never merges
dataframes, returns joined rows, or changes the existing single-source context.
"""

from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
from itertools import combinations
import json
import re
from typing import Any, Dict, Iterable
from uuid import uuid4

import pandas as pd
from pandas.api.types import (
    is_bool_dtype,
    is_datetime64_any_dtype,
    is_numeric_dtype,
    is_string_dtype,
)

from backend.repositories.source_relationship_repository import (
    SourceRelationshipRepositoryError,
    create_relationship as persist_relationship,
    delete_relationship as delete_persisted_relationship,
    get_relationship as get_persisted_relationship,
    list_relationships as list_persisted_relationships,
    update_relationship as update_persisted_relationship,
)
from backend.repositories.source_workspace_repository import get_source, get_source_private_locator, get_workspace
from backend.services.dataset_context import load_datahub_dataset


CARDINALITIES = {"one_to_one", "one_to_many", "many_to_one", "many_to_many"}
JOIN_BEHAVIORS = {"inner", "left", "right", "full"}
FILTER_DIRECTIONS = {"none", "left_to_right", "right_to_left", "both"}
SEMANTIC_FILTER_DIRECTIONS = {
    "one_to_one": "both",
    "one_to_many": "left_to_right",
    "many_to_one": "right_to_left",
    "many_to_many": "none",
}
ROW_MULTIPLICATION_WARNING = 2.0
KEY_ISSUE_SAMPLE_LIMIT = 50


class SourceRelationshipError(ValueError):
    """Stable service error suitable for route translation."""

    def __init__(self, code: str, message: str, diagnostics=None):
        super().__init__(message)
        self.code = code
        self.diagnostics = diagnostics or []


def _utc_now() -> str:
    """Return a timezone-aware timestamp in the project's public format."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _diagnostic(
    code: str,
    severity: str,
    message: str,
    next_action: str,
    **evidence,
) -> Dict[str, Any]:
    """Build deterministic, value-safe validation evidence."""
    item = {
        "code": code,
        "severity": severity,
        "message": message,
        "next_action": next_action,
    }
    if evidence:
        item["evidence"] = evidence
    return item


def _raise_repository_error(exc: SourceRelationshipRepositoryError):
    """Translate repository invariants without leaking SQL details."""
    raise SourceRelationshipError(exc.code, str(exc)) from exc


def _normalize_field_pairs(value: Any) -> list[Dict[str, str]]:
    """Validate ordered composite-key pairs and reject duplicate components."""
    if not isinstance(value, list) or not value:
        raise SourceRelationshipError(
            "invalid_field_pairs", "field_pairs must contain at least one ordered field pair."
        )
    normalized = []
    seen_left = set()
    seen_right = set()
    for position, item in enumerate(value):
        if not isinstance(item, dict):
            raise SourceRelationshipError(
                "invalid_field_pairs", f"field_pairs[{position}] must be an object."
            )
        left_field = str(item.get("left_field") or "").strip()
        right_field = str(item.get("right_field") or "").strip()
        if not left_field or not right_field:
            raise SourceRelationshipError(
                "invalid_field_pairs",
                f"field_pairs[{position}] requires left_field and right_field.",
            )
        if left_field in seen_left or right_field in seen_right:
            raise SourceRelationshipError(
                "invalid_field_pairs", "Composite relationship fields must not repeat."
            )
        seen_left.add(left_field)
        seen_right.add(right_field)
        normalized.append({"left_field": left_field, "right_field": right_field})
    return normalized


def _normalize_contract(
    payload: Dict[str, Any], *, require_sources: bool, existing: Dict[str, Any] | None = None
) -> Dict[str, Any]:
    """Normalize caller configuration before any durable write."""
    if not isinstance(payload, dict):
        raise SourceRelationshipError("invalid_relationship", "A JSON relationship object is required.")
    normalized: Dict[str, Any] = {}
    if require_sources or "left_source_id" in payload:
        normalized["left_source_id"] = str(payload.get("left_source_id") or "").strip()
    if require_sources or "right_source_id" in payload:
        normalized["right_source_id"] = str(payload.get("right_source_id") or "").strip()
    if require_sources and (not normalized["left_source_id"] or not normalized["right_source_id"]):
        raise SourceRelationshipError(
            "invalid_relationship", "left_source_id and right_source_id are required."
        )
    if (
        "left_source_id" in normalized
        and "right_source_id" in normalized
        and normalized["left_source_id"] == normalized["right_source_id"]
    ):
        raise SourceRelationshipError(
            "invalid_relationship", "A relationship must connect two different sources."
        )
    if require_sources or "field_pairs" in payload:
        normalized["field_pairs"] = _normalize_field_pairs(payload.get("field_pairs"))

    if existing is None:
        # Older API clients sending an explicit join retain their existing contract.
        default_mode = "legacy_merge" if payload.get("join_behavior") is not None else "semantic"
        mode = payload.get("execution_mode", default_mode)
        if mode not in ("legacy_merge", "semantic"):
            raise SourceRelationshipError("invalid_relationship", "Unknown relationship execution_mode.")
        normalized["execution_mode"] = mode
    else:
        mode = existing["execution_mode"]
        if payload.get("execution_mode", mode) != mode:
            raise SourceRelationshipError(
                "relationship_execution_mode_immutable",
                "Changing relationship execution mode requires creating and confirming a new relationship.",
            )

    infer_cardinality = (
        mode == "semantic"
        and require_sources
        and existing is None
        and payload.get("cardinality") is None
    )
    enum_fields = {
        "cardinality": (CARDINALITIES, "many_to_one" if mode == "semantic" else "one_to_many"),
    }
    if mode == "legacy_merge":
        enum_fields.update({
            "join_behavior": (JOIN_BEHAVIORS, "left"),
            "filter_direction": (FILTER_DIRECTIONS, "left_to_right"),
        })
    for field, (allowed, default) in enum_fields.items():
        if field == "cardinality" and infer_cardinality:
            normalized["cardinality"] = default
            normalized["_infer_cardinality"] = True
            continue
        if require_sources or field in payload:
            value = payload.get(field, default)
            if not isinstance(value, str) or value not in allowed:
                raise SourceRelationshipError(
                    "invalid_relationship",
                    f"{field} must be one of {sorted(allowed)}.",
                )
            normalized[field] = value
    if mode == "semantic" and "cardinality" in normalized:
        normalized["filter_direction"] = SEMANTIC_FILTER_DIRECTIONS[normalized["cardinality"]]
    if "is_suggested" in payload:
        normalized["is_suggested"] = bool(payload["is_suggested"])
    if "is_confirmed" in payload:
        normalized["is_confirmed"] = bool(payload["is_confirmed"])
    return normalized


def _source_fingerprints(left_source: Dict[str, Any], right_source: Dict[str, Any]) -> Dict[str, Any]:
    """Capture both content and schema identities used during validation."""
    return {
        "left": {
            "source_id": left_source["source_id"],
            "content_fingerprint": left_source["content_fingerprint"],
            "schema_version": left_source["schema_version"],
        },
        "right": {
            "source_id": right_source["source_id"],
            "content_fingerprint": right_source["content_fingerprint"],
            "schema_version": right_source["schema_version"],
        },
    }


def _dtype_family(series: pd.Series) -> str:
    """Map implementation-specific pandas dtypes to compatibility families."""
    if is_bool_dtype(series.dtype):
        return "boolean"
    if is_numeric_dtype(series.dtype):
        return "numeric"
    if is_datetime64_any_dtype(series.dtype):
        return "datetime"
    if is_string_dtype(series.dtype) or series.dtype == object:
        return "string"
    return str(series.dtype)


def _key_series(frame: pd.DataFrame, fields: list[str]) -> pd.Series:
    """Build hashable composite keys while retaining null-bearing rows."""
    if len(fields) == 1:
        return frame[fields[0]].map(lambda value: (value,))
    return frame[fields].apply(lambda row: tuple(row.tolist()), axis=1)


def _non_null_keys(frame: pd.DataFrame, fields: list[str]) -> pd.Series:
    """Return key tuples only for rows with every composite component present."""
    complete = frame[fields].notna().all(axis=1)
    return _key_series(frame.loc[complete], fields)


def _profile_keys(
    left: pd.DataFrame,
    right: pd.DataFrame,
    left_fields: list[str],
    right_fields: list[str],
    *,
    sample_issues: bool = False,
) -> Dict[str, Any]:
    """Compute aggregate trust evidence without exposing source values."""
    left_complete = left[left_fields].notna().all(axis=1)
    right_complete = right[right_fields].notna().all(axis=1)
    left_keys = _non_null_keys(left, left_fields)
    right_keys = _non_null_keys(right, right_fields)
    left_counts = left_keys.value_counts(dropna=False)
    right_counts = right_keys.value_counts(dropna=False)
    left_key_set = set(left_counts.index)
    right_key_set = set(right_counts.index)
    overlap = left_key_set & right_key_set
    estimated_rows = int(sum(int(left_counts[key]) * int(right_counts[key]) for key in overlap))
    left_rows = int(left.shape[0])
    right_rows = int(right.shape[0])
    profile = {
        "left_row_count": left_rows,
        "right_row_count": right_rows,
        "left_null_rate": round(1.0 - (float(left_complete.sum()) / max(left_rows, 1)), 6),
        "right_null_rate": round(1.0 - (float(right_complete.sum()) / max(right_rows, 1)), 6),
        "left_unique": bool(left_counts.empty or (left_counts <= 1).all()),
        "right_unique": bool(right_counts.empty or (right_counts <= 1).all()),
        "left_distinct_keys": int(len(left_key_set)),
        "right_distinct_keys": int(len(right_key_set)),
        "left_missing_rows": left_rows - len(left_keys),
        "right_missing_rows": right_rows - len(right_keys),
        "left_repeated_rows": int(left_counts[left_counts > 1].sum()),
        "right_repeated_rows": int(right_counts[right_counts > 1].sum()),
        "left_unmatched_key_count": int(len(left_key_set - right_key_set)),
        "right_unmatched_key_count": int(len(right_key_set - left_key_set)),
        "left_without_match_rows": len(left_keys) - int(left_counts.reindex(list(overlap)).sum()),
        "right_without_match_rows": len(right_keys) - int(right_counts.reindex(list(overlap)).sum()),
        "left_unmatched_rate": round(float(len(left_key_set - right_key_set)) / max(len(left_key_set), 1), 6),
        "right_unmatched_rate": round(float(len(right_key_set - left_key_set)) / max(len(right_key_set), 1), 6),
        "estimated_join_rows": estimated_rows,
        "estimated_row_multiplication": round(float(estimated_rows) / max(left_rows, 1), 6),
    }
    if sample_issues:
        for side, complete, keys in (
            ("left", left_complete, left_keys), ("right", right_complete, right_keys)
        ):
            repeated = iter(keys.duplicated(keep=False))
            issues = []
            for row_number, present in enumerate(complete, start=1):
                if not present:
                    issues.append({"row_number": row_number, "reason": "missing"})
                elif next(repeated):
                    issues.append({"row_number": row_number, "reason": "repeated"})
                if len(issues) == KEY_ISSUE_SAMPLE_LIMIT:
                    break
            profile[f"{side}_issue_sample"] = issues
    return profile


def _declared_cardinality_matches(cardinality: str, profile: Dict[str, Any]) -> bool:
    """Compare observed key uniqueness with the declared relationship grain."""
    left_unique = profile["left_unique"]
    right_unique = profile["right_unique"]
    return {
        "one_to_one": left_unique and right_unique,
        "one_to_many": left_unique,
        "many_to_one": right_unique,
        "many_to_many": not left_unique and not right_unique,
    }[cardinality]


def _observed_cardinality(left_unique: bool, right_unique: bool) -> str:
    left = "one" if left_unique else "many"
    right = "one" if right_unique else "many"
    return f"{left}_to_{right}"


def semantic_many_side(cardinality: str) -> str | None:
    """Identify the row-preserving endpoint for a many-to-one lookup."""
    return {"many_to_one": "left", "one_to_many": "right"}.get(cardinality)


def _active_edges(workspace_id: str, excluded_id: str) -> list[tuple[str, str]]:
    """Return the active source graph without the relationship being validated."""
    return [
        (item["left_source_id"], item["right_source_id"])
        for item in list_persisted_relationships(workspace_id)
        if item["is_active"] and item["relationship_id"] != excluded_id
    ]


def _has_path(edges: Iterable[tuple[str, str]], start: str, target: str) -> bool:
    """Test undirected reachability for cycle and path-ambiguity diagnostics."""
    adjacency: Dict[str, set[str]] = {}
    for left, right in edges:
        adjacency.setdefault(left, set()).add(right)
        adjacency.setdefault(right, set()).add(left)
    pending = [start]
    visited = set()
    while pending:
        node = pending.pop()
        if node == target:
            return True
        if node in visited:
            continue
        visited.add(node)
        pending.extend(adjacency.get(node, set()) - visited)
    return False


def _topology_diagnostics(relationship: Dict[str, Any]) -> list[Dict[str, Any]]:
    """Explain whether activating this edge would create competing join paths."""
    active = [
        item for item in list_persisted_relationships(relationship["workspace_id"])
        if item["is_active"] and item["relationship_id"] != relationship["relationship_id"]
    ]
    endpoints = {relationship["left_source_id"], relationship["right_source_id"]}
    diagnostics = []
    if any(
        item["execution_mode"] != relationship["execution_mode"]
        and endpoints.intersection((item["left_source_id"], item["right_source_id"]))
        for item in active
    ):
        diagnostics.append(_diagnostic(
            "mixed_relationship_execution_unsupported",
            "error",
            "This semantic relationship and an explicit merge would share an analysis path.",
            "Deactivate the conflicting link or use one execution mode for the path.",
        ))
    edges = [(item["left_source_id"], item["right_source_id"]) for item in active]
    if not _has_path(edges, relationship["left_source_id"], relationship["right_source_id"]):
        return diagnostics
    return diagnostics + [
        _diagnostic(
            "relationship_cycle",
            "error",
            "Activating this relationship would create a cycle in the workspace source graph.",
            "Keep this relationship inactive or deactivate another edge in the cycle.",
        ),
        _diagnostic(
            "ambiguous_active_path",
            "error",
            "The sources would have more than one active relationship path.",
            "Leave exactly one active path between these sources.",
        ),
    ]


def _load_validation_inputs(relationship: Dict[str, Any]):
    """Load member identities and source frames using existing source resolution."""
    workspace = get_workspace(relationship["workspace_id"])
    if workspace is None:
        raise SourceRelationshipError(
            "workspace_not_found", f"Workspace '{relationship['workspace_id']}' was not found."
        )
    member_ids = {item["source_id"] for item in workspace["sources"]}
    sources = []
    frames = []
    for source_id in (relationship["left_source_id"], relationship["right_source_id"]):
        source = get_source(source_id)
        if source is None:
            raise SourceRelationshipError("source_not_found", f"Source '{source_id}' was not found.")
        if source_id not in member_ids:
            raise SourceRelationshipError(
                "source_not_in_workspace",
                f"Source '{source_id}' is not a member of workspace '{relationship['workspace_id']}'.",
            )
        try:
            frame = load_datahub_dataset(source_id)["dataframe"]
        except Exception as exc:
            raise SourceRelationshipError(
                "source_unavailable", f"Source '{source_id}' could not be profiled."
            ) from exc
        sources.append(source)
        frames.append(frame)
    return workspace, sources[0], sources[1], frames[0], frames[1]


def _evaluate_relationship(
    relationship: Dict[str, Any], *, preview: bool = False
) -> Dict[str, Any]:
    """Produce a complete validation result without persisting joined data."""
    workspace, left_source, right_source, left, right = _load_validation_inputs(relationship)
    diagnostics: list[Dict[str, Any]] = []
    left_fields = [pair["left_field"] for pair in relationship["field_pairs"]]
    right_fields = [pair["right_field"] for pair in relationship["field_pairs"]]
    missing_left = [field for field in left_fields if field not in left.columns]
    missing_right = [field for field in right_fields if field not in right.columns]
    if missing_left or missing_right:
        diagnostics.append(
            _diagnostic(
                "relationship_field_missing",
                "error",
                "One or more configured relationship fields are absent from the current source schemas.",
                "Select fields that exist in both sources and validate again.",
                missing_left_fields=missing_left,
                missing_right_fields=missing_right,
            )
        )
        return {
            "validation_state": "invalid",
            "diagnostics": diagnostics,
            "source_fingerprints": _source_fingerprints(left_source, right_source),
        }

    incompatible = []
    for left_field, right_field in zip(left_fields, right_fields):
        left_family = _dtype_family(left[left_field])
        right_family = _dtype_family(right[right_field])
        if left_family != right_family:
            incompatible.append(
                {
                    "left_field": left_field,
                    "left_type": left_family,
                    "right_field": right_field,
                    "right_type": right_family,
                }
            )
    if incompatible:
        diagnostics.append(
            _diagnostic(
                "relationship_type_mismatch",
                "error",
                "Configured relationship fields have incompatible data types.",
                "Normalize the key types or choose compatible fields.",
                incompatible_pairs=incompatible,
            )
        )
        return {
            "validation_state": "invalid",
            "diagnostics": diagnostics,
            "source_fingerprints": _source_fingerprints(left_source, right_source),
        }

    profile = _profile_keys(left, right, left_fields, right_fields, sample_issues=preview)
    semantic = relationship["execution_mode"] == "semantic"
    inferred_fields: Dict[str, Any] = {}
    if semantic and relationship.get("_infer_cardinality"):
        inferred_cardinality = _observed_cardinality(profile["left_unique"], profile["right_unique"])
        relationship = {
            **relationship,
            "cardinality": inferred_cardinality,
            "filter_direction": SEMANTIC_FILTER_DIRECTIONS[inferred_cardinality],
        }
        inferred_fields = {
            "cardinality": inferred_cardinality,
            "filter_direction": SEMANTIC_FILTER_DIRECTIONS[inferred_cardinality],
        }
    if preview or semantic:
        left_id, right_id = left_source["source_id"], right_source["source_id"]
        primary_id = workspace["primary_source_id"]
        edges = _active_edges(workspace["workspace_id"], relationship.get("relationship_id"))
        left_at_grain = _has_path(edges, primary_id, left_id)
        right_at_grain = _has_path(edges, primary_id, right_id)
    if semantic:
        aliases = {item["source_id"]: item["alias"] for item in workspace["sources"]}
        left_label = aliases.get(left_source["source_id"]) or left_source.get("name") or "left source"
        right_label = aliases.get(right_source["source_id"]) or right_source.get("name") or "right source"
        many_side = semantic_many_side(relationship["cardinality"])
        grain_side = None
        if left_at_grain != right_at_grain:
            grain_side = "left" if left_at_grain else "right"
        retained_side = many_side or (grain_side if relationship["cardinality"] == "one_to_one" else None)
        retained_sides = [retained_side] if retained_side else []
        if many_side and grain_side and grain_side != many_side:
            diagnostics.append(_diagnostic(
                "semantic_reverse_traversal_unsupported",
                "error",
                "This path would expand the analysis from unique keys to repeating rows.",
                "Choose an analysis primary source on the repeating side or use a model at that grain.",
            ))
        if relationship["cardinality"] != "many_to_many":
            if retained_sides == ["left"]:
                execution_message = (
                    f"Keep every {left_label} row and add {right_label} details where available. "
                    "Missing lookup values stay blank."
                )
            elif retained_sides == ["right"]:
                execution_message = (
                    f"Keep every {right_label} row and add {left_label} details where available. "
                    "Missing lookup values stay blank."
                )
            else:
                execution_message = (
                    "Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank."
                )
            diagnostics.append(_diagnostic(
                "semantic_relationship_execution",
                "info",
                execution_message,
                "Save the relationship to apply this lookup in the active model.",
                retained_unmatched_sides=retained_sides,
                filter_direction=relationship["filter_direction"],
            ))
    else:
        retained_sides = {
            "inner": [], "left": ["left"], "right": ["right"], "full": ["left", "right"],
        }[relationship["join_behavior"]]
    profile["retained_unmatched_sides"] = retained_sides
    if preview:
        left_unique, right_unique = profile["left_unique"], profile["right_unique"]
        profile["observed_cardinality"] = _observed_cardinality(left_unique, right_unique)
        positions = {source["source_id"]: index for index, source in enumerate(workspace["sources"])}
        # Prefer the primary-connected side. With no anchor, use the repeating
        # side first and fall back to the workspace's stable source order.
        swap = (right_at_grain, not right_unique, -positions[right_id]) > (
            left_at_grain, not left_unique, -positions[left_id]
        )
        profile["recommended_order"] = "swap" if swap else "as_selected"
        profile["recommended_cardinality"] = (
            _observed_cardinality(right_unique, left_unique) if swap else profile["observed_cardinality"]
        )
    diagnostics.append(
        _diagnostic(
            "relationship_key_profile",
            "info",
            "Relationship keys were profiled for uniqueness, nulls, and overlap.",
            "Review the aggregate evidence before confirming the relationship.",
            **profile,
        )
    )
    if profile["left_null_rate"] or profile["right_null_rate"]:
        diagnostics.append(
            _diagnostic(
                "relationship_key_nulls",
                "info",
                "Some rows have null relationship-key components.",
                "Null keys remain unmatched in semantic relationships." if semantic else
                "Review whether null-key rows should remain unmatched.",
                left_null_rate=profile["left_null_rate"],
                right_null_rate=profile["right_null_rate"],
            )
        )
    if profile["left_unmatched_key_count"] or profile["right_unmatched_key_count"]:
        diagnostics.append(
            _diagnostic(
                "relationship_unmatched_keys",
                "info",
                "Some distinct keys do not have a counterpart in the other source.",
                "Review unmatched rows before confirmation." if semantic else
                "Review unmatched-key rates and the configured join behavior.",
                left_unmatched_key_count=profile["left_unmatched_key_count"],
                right_unmatched_key_count=profile["right_unmatched_key_count"],
                left_unmatched_rate=profile["left_unmatched_rate"],
                right_unmatched_rate=profile["right_unmatched_rate"],
                left_without_match_rows=profile["left_without_match_rows"],
                right_without_match_rows=profile["right_without_match_rows"],
                retained_unmatched_sides=retained_sides,
            )
        )
    if not _declared_cardinality_matches(relationship["cardinality"], profile):
        diagnostics.append(
            _diagnostic(
                "declared_cardinality_mismatch",
                "error",
                "Observed key uniqueness does not support the declared cardinality.",
                "Correct the cardinality or clean duplicate keys before confirmation.",
                declared_cardinality=relationship["cardinality"],
                left_unique=profile["left_unique"],
                right_unique=profile["right_unique"],
            )
        )
    if profile["estimated_row_multiplication"] > ROW_MULTIPLICATION_WARNING:
        diagnostics.append(
            _diagnostic(
                "estimated_row_multiplication",
                "warning",
                "The key profile indicates material row multiplication if execution is later enabled.",
                "Review duplicate keys and grain before joined execution is implemented.",
                estimated_join_rows=profile["estimated_join_rows"],
                estimated_row_multiplication=profile["estimated_row_multiplication"],
                warning_threshold=ROW_MULTIPLICATION_WARNING,
            )
        )
    if not preview:
        diagnostics.extend(_topology_diagnostics(relationship))

    error_codes = {item["code"] for item in diagnostics if item["severity"] == "error"}
    if relationship["cardinality"] == "many_to_many":
        diagnostics.append(
            _diagnostic(
                "many_to_many_execution_unsupported",
                "error",
                "Many-to-many relationship execution is not supported.",
                "Keep the relationship inactive or remodel it through a governed bridge source.",
            )
        )
        validation_state = "blocked"
    elif {"relationship_cycle", "ambiguous_active_path"} & error_codes:
        validation_state = "blocked"
    elif error_codes:
        validation_state = "invalid"
    else:
        validation_state = "valid"
    return {
        **inferred_fields,
        "validation_state": validation_state,
        "diagnostics": diagnostics,
        "source_fingerprints": _source_fingerprints(left_source, right_source),
    }


def preview_relationship_keys(workspace_id: str, payload: Dict[str, Any]) -> list[Dict[str, Any]]:
    """Check selected join fields and cardinality without saving or activating a relationship."""
    contract = _normalize_contract(payload, require_sources=True)
    result = _evaluate_relationship(
        {"workspace_id": workspace_id, "relationship_id": payload.get("relationship_id"), **contract},
        preview=True,
    )
    return result["diagnostics"]


def create_relationship(workspace_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Persist a draft or create a validated active relationship atomically."""
    contract = _normalize_contract(payload, require_sources=True)
    timestamp = _utc_now()
    record = {
        "relationship_id": f"rel_{uuid4().hex}",
        "workspace_id": workspace_id,
        **contract,
        "is_active": False,
        "is_suggested": bool(contract.get("is_suggested", False)),
        "is_confirmed": bool(contract.get("is_confirmed", False)),
        "validation_state": "unvalidated",
        "diagnostics": [],
        "source_fingerprints": {},
        "version": 1,
        "created_at": timestamp,
        "updated_at": timestamp,
        "validated_at": None,
    }
    expected_workspace_version = None
    if payload.get("is_active"):
        result, expected_workspace_version = _prepare_activation(record, payload)
        record.update(result)
    elif payload.get("validate"):
        record.update(_evaluate_relationship(record), validated_at=timestamp)
    record.pop("_infer_cardinality", None)
    try:
        return persist_relationship(record, expected_workspace_version=expected_workspace_version)
    except SourceRelationshipRepositoryError as exc:
        _raise_repository_error(exc)


def _is_stale(relationship: Dict[str, Any]) -> bool:
    """Compare current source identities with the last validation snapshot."""
    if not relationship["validated_at"] or not relationship["source_fingerprints"]:
        return False
    current_sources = [
        get_source(relationship["left_source_id"]),
        get_source(relationship["right_source_id"]),
    ]
    if any(source is None for source in current_sources):
        return True
    return _source_fingerprints(*current_sources) != relationship["source_fingerprints"]


def _reconcile_staleness(relationship: Dict[str, Any]) -> Dict[str, Any]:
    """Persist a one-time stale transition when source content or schema changed."""
    if relationship["validation_state"] == "stale" or not _is_stale(relationship):
        return relationship
    diagnostics = [
        _diagnostic(
            "relationship_source_stale",
            "error",
            "A source fingerprint or schema version changed after relationship validation.",
            "Validate the relationship against the current sources before activation.",
        )
    ]
    try:
        return update_persisted_relationship(
            relationship["workspace_id"],
            relationship["relationship_id"],
            {
                "is_active": False,
                "validation_state": "stale",
                "diagnostics": diagnostics,
                "updated_at": _utc_now(),
            },
            expected_version=relationship["version"],
        )
    except SourceRelationshipRepositoryError as exc:
        _raise_repository_error(exc)


def get_relationship(workspace_id: str, relationship_id: str) -> Dict[str, Any]:
    """Retrieve an isolated relationship and surface staleness immediately."""
    relationship = get_persisted_relationship(workspace_id, relationship_id)
    if relationship is None:
        # Avoid revealing whether the stable ID exists in a different workspace.
        raise SourceRelationshipError(
            "relationship_not_found",
            f"Relationship '{relationship_id}' was not found in workspace '{workspace_id}'.",
        )
    return _reconcile_staleness(relationship)


def list_relationships(workspace_id: str) -> list[Dict[str, Any]]:
    """Retrieve workspace relationships and reconcile every validation snapshot."""
    try:
        relationships = list_persisted_relationships(workspace_id)
    except SourceRelationshipRepositoryError as exc:
        _raise_repository_error(exc)
    return [_reconcile_staleness(item) for item in relationships]


def validate_relationship(workspace_id: str, relationship_id: str) -> Dict[str, Any]:
    """Re-profile a relationship and persist explainable trust diagnostics."""
    relationship = get_relationship(workspace_id, relationship_id)
    result = _evaluate_relationship(relationship)
    timestamp = _utc_now()
    try:
        return update_persisted_relationship(
            workspace_id,
            relationship_id,
            {
                # Any validation failure automatically removes an unsafe active edge.
                "is_active": relationship["is_active"] and result["validation_state"] == "valid",
                **result,
                "validated_at": timestamp,
                "updated_at": timestamp,
            },
            expected_version=relationship["version"],
        )
    except SourceRelationshipRepositoryError as exc:
        _raise_repository_error(exc)


def _prepare_activation(relationship: Dict[str, Any], payload: Dict[str, Any]):
    """Validate the proposed configuration before any durable write."""
    if payload.get("is_confirmed") is not True:
        raise SourceRelationshipError(
            "relationship_confirmation_required",
            "Explicit confirmation is required before a relationship can become active.",
        )
    workspace = get_workspace(relationship["workspace_id"])
    if workspace is None:
        raise SourceRelationshipError("workspace_not_found", "The relationship workspace was not found.")
    result = _evaluate_relationship(relationship)
    if result["validation_state"] != "valid":
        raise SourceRelationshipError(
            "relationship_not_activatable",
            "Only a freshly valid relationship can become active.",
            result["diagnostics"],
        )
    return {**result, "is_active": True, "validated_at": _utc_now()}, workspace["version"]


def update_relationship(
    workspace_id: str, relationship_id: str, payload: Dict[str, Any]
) -> Dict[str, Any]:
    """Update configuration, invalidate old evidence, and guard activation."""
    relationship = get_relationship(workspace_id, relationship_id)
    expected_version = payload.get("version") if isinstance(payload, dict) else None
    requested_active = bool(payload.get("is_active")) if isinstance(payload, dict) and "is_active" in payload else None
    contract = _normalize_contract(payload, require_sources=False, existing=relationship)
    proposed = {**relationship, **contract}
    if proposed["left_source_id"] == proposed["right_source_id"]:
        raise SourceRelationshipError("invalid_relationship", "A relationship must connect two different sources.")
    if expected_version is not None and expected_version != relationship["version"]:
        raise SourceRelationshipError(
            "relationship_version_conflict",
            f"Relationship '{relationship_id}' changed after version {expected_version}.",
        )
    configuration_fields = {
        "left_source_id", "right_source_id", "field_pairs", "cardinality",
        "join_behavior", "filter_direction",
    }
    changes = dict(contract)
    if configuration_fields & set(changes):
        changes.update(
            {
                "is_active": False,
                "validation_state": "unvalidated",
                "diagnostics": [],
                "source_fingerprints": {},
                "validated_at": None,
            }
        )
    expected_workspace_version = None
    if requested_active:
        result, expected_workspace_version = _prepare_activation(proposed, payload)
        changes.update(result)
    elif requested_active is False or (relationship["is_active"] and not proposed["is_confirmed"]):
        changes["is_active"] = False
    changes["updated_at"] = _utc_now()
    if changes.keys() == {"updated_at"} and requested_active is None:
        return relationship
    try:
        return update_persisted_relationship(
            workspace_id,
            relationship_id,
            changes,
            expected_version=relationship["version"],
            expected_workspace_version=expected_workspace_version,
        )
    except SourceRelationshipRepositoryError as exc:
        _raise_repository_error(exc)


def delete_relationship(workspace_id: str, relationship_id: str) -> None:
    """Delete one relationship without affecting either source record."""
    try:
        delete_persisted_relationship(workspace_id, relationship_id, updated_at=_utc_now())
    except SourceRelationshipRepositoryError as exc:
        _raise_repository_error(exc)


def _normalized_field_name(field: str) -> str:
    """Normalize names for conservative evidence-backed candidate matching."""
    return re.sub(r"[^a-z0-9]", "", field.lower())


def _postgres_candidates(workspace: Dict[str, Any]) -> list[Dict[str, Any]]:
    """Suggest declared keys recorded with the snapshots, with no database connection."""
    candidates = {}
    fields_by_source = {}
    for member in workspace["sources"]:
        source = get_source(member["source_id"])
        if source is not None:
            fields_by_source[source["source_id"]] = {column["name"] for column in source["schema"]}
    for fk_source_id, fk_fields in fields_by_source.items():
        locator = get_source_private_locator(fk_source_id) or {}
        for constraint in locator.get("postgres_foreign_keys", []):
            referenced_id = constraint["right_source_id"]
            referenced_fields = fields_by_source.get(referenced_id, set())
            pairs = constraint["field_pairs"]
            if any(pair["left_field"] not in fk_fields or pair["right_field"] not in referenced_fields for pair in pairs):
                continue
            left_id, right_id = fk_source_id, referenced_id
            cardinality = "many_to_one"
            if referenced_id == workspace["primary_source_id"]:
                left_id, right_id = right_id, left_id
                pairs = [{"left_field": pair["right_field"], "right_field": pair["left_field"]} for pair in pairs]
                cardinality = "one_to_many"
            identity = json.dumps([workspace["workspace_id"], left_id, right_id, pairs], sort_keys=True)
            candidate_id = f"cand_{sha256(identity.encode('utf-8')).hexdigest()[:24]}"
            candidates[candidate_id] = {
                "candidate_id": candidate_id,
                "workspace_id": workspace["workspace_id"],
                "left_source_id": left_id,
                "right_source_id": right_id,
                "field_pairs": pairs,
                "cardinality": cardinality,
                "execution_mode": "semantic",
                "filter_direction": SEMANTIC_FILTER_DIRECTIONS[cardinality],
                "is_active": False,
                "is_suggested": True,
                "is_confirmed": False,
                "confirmation_required": True,
                "confidence": 1.0,
                "evidence": {
                    "kind": "postgres_foreign_key",
                    "constraint_name": constraint["constraint_name"],
                    "referencing_source_id": fk_source_id,
                },
                "explanation": "PostgreSQL declares a foreign key between these columns. Validate the saved snapshots before activating.",
            }
    return list(candidates.values())


def profile_candidates(workspace_id: str) -> list[Dict[str, Any]]:
    """Suggest declared PostgreSQL keys or profile compatible names for other workspaces."""
    workspace = get_workspace(workspace_id)
    if workspace is None:
        raise SourceRelationshipError(
            "workspace_not_found", f"Workspace '{workspace_id}' was not found."
        )
    if workspace["workspace_kind"] == "postgres":
        return _postgres_candidates(workspace)
    candidates = []
    members = workspace["sources"]
    for left_member, right_member in combinations(members, 2):
        left_source = get_source(left_member["source_id"])
        right_source = get_source(right_member["source_id"])
        try:
            left = load_datahub_dataset(left_member["source_id"])["dataframe"]
            right = load_datahub_dataset(right_member["source_id"])["dataframe"]
        except Exception as exc:
            raise SourceRelationshipError(
                "source_unavailable", "A workspace source could not be profiled for candidates."
            ) from exc
        right_by_name = {_normalized_field_name(str(field)): str(field) for field in right.columns}
        for left_field in map(str, left.columns):
            right_field = right_by_name.get(_normalized_field_name(left_field))
            if not right_field or _dtype_family(left[left_field]) != _dtype_family(right[right_field]):
                continue
            profile = _profile_keys(left, right, [left_field], [right_field])
            overlap_count = min(profile["left_distinct_keys"], profile["right_distinct_keys"])
            matched_ratio = 1.0 - max(profile["left_unmatched_rate"], profile["right_unmatched_rate"])
            if overlap_count == 0 or matched_ratio <= 0:
                continue
            cardinality = _observed_cardinality(profile["left_unique"], profile["right_unique"])
            identity = json.dumps(
                [workspace_id, left_source["source_id"], left_field, right_source["source_id"], right_field],
                separators=(",", ":"),
            )
            candidates.append(
                {
                    "candidate_id": f"cand_{sha256(identity.encode('utf-8')).hexdigest()[:24]}",
                    "workspace_id": workspace_id,
                    "left_source_id": left_source["source_id"],
                    "right_source_id": right_source["source_id"],
                    "field_pairs": [{"left_field": left_field, "right_field": right_field}],
                    "cardinality": cardinality,
                    "execution_mode": "semantic",
                    "filter_direction": SEMANTIC_FILTER_DIRECTIONS[cardinality],
                    "is_active": False,
                    "is_suggested": True,
                    "is_confirmed": False,
                    "confidence": round(max(0.0, min(1.0, 0.6 + (0.4 * matched_ratio))), 6),
                    "evidence": {
                        "field_name_match": True,
                        "type_family": _dtype_family(left[left_field]),
                        "matched_key_ratio": round(matched_ratio, 6),
                        "left_unique": profile["left_unique"],
                        "right_unique": profile["right_unique"],
                    },
                    "explanation": "Matching field names, compatible types, and overlapping profiled keys support this proposal but do not prove join correctness.",
                    "confirmation_required": True,
                }
            )
    return sorted(candidates, key=lambda item: (-item["confidence"], item["candidate_id"]))
