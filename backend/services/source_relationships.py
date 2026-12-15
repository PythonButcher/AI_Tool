"""Profiling and trust validation for governed workspace relationships.

The service reads source data only to produce diagnostics. It never merges
dataframes, returns joined rows, or changes the existing single-source context.
"""

from __future__ import annotations

from contextlib import closing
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

from backend.db.backend_db import get_db_connection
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
from backend.services.semantic_grain import derive_grain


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
    # Iterating columns as tuples preserves exact integer keys in mixed numeric rows.
    return pd.Series(list(frame[fields].itertuples(index=False, name=None)), index=frame.index, dtype=object)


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
        "matched_distinct_keys": int(len(overlap)),
        "estimated_join_rows": estimated_rows,
        # Order-independent fanout: a join can only exceed the larger input
        # when both key sides repeat (a true many-to-many expansion). A valid
        # lookup therefore never reports multiplication, whichever table is
        # listed first. Legacy merges re-anchor this basis in the evaluator.
        "estimated_row_multiplication": round(float(estimated_rows) / max(left_rows, right_rows, 1), 6),
        "row_multiplication_basis": "larger_source",
        "estimated_left_fanout": round(float(estimated_rows) / max(left_rows, 1), 6),
        "estimated_right_fanout": round(float(estimated_rows) / max(right_rows, 1), 6),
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


def _normalized_key_overlap(
    left: pd.DataFrame, right: pd.DataFrame, left_fields: list[str], right_fields: list[str]
) -> int:
    """Count distinct keys that match after trimming whitespace and ignoring case.

    Exact matching remains the execution rule. This count only detects keys
    that would match after a routine cleaning step, so the validator can name
    the cause instead of reporting unexplained blank lookups.
    """
    def normalized(frame: pd.DataFrame, fields: list[str]) -> set:
        keys = _non_null_keys(frame, fields)
        return {
            tuple(value.strip().casefold() if isinstance(value, str) else value for value in key)
            for key in keys
        }

    return len(normalized(left, left_fields) & normalized(right, right_fields))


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


def _active_relationships(workspace_id: str, excluded_id: str | None) -> list[Dict[str, Any]]:
    """Return the active relationship graph without the relationship being validated."""
    return [
        item for item in list_persisted_relationships(workspace_id)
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


def _topology_diagnostics(
    relationship: Dict[str, Any], active: list[Dict[str, Any]] | None = None
) -> list[Dict[str, Any]]:
    """Explain whether activating this edge would create competing join paths."""
    if active is None:
        active = _active_relationships(relationship["workspace_id"], relationship.get("relationship_id"))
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


def _load_validation_inputs(relationship: Dict[str, Any], frame_cache: Dict[str, Any] | None = None):
    """Load member identities and source frames using existing source resolution.

    ``frame_cache`` lets callers that evaluate many proposals (candidate
    profiling) read each snapshot once.
    """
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
            if frame_cache is not None and source_id in frame_cache:
                frame = frame_cache[source_id]
            else:
                frame = load_datahub_dataset(source_id)["dataframe"]
                if frame_cache is not None:
                    frame_cache[source_id] = frame
        except Exception as exc:
            raise SourceRelationshipError(
                "source_unavailable", f"Source '{source_id}' could not be profiled."
            ) from exc
        sources.append(source)
        frames.append(frame)
    return workspace, sources[0], sources[1], frames[0], frames[1]


def _evaluate_relationship(
    relationship: Dict[str, Any], *, preview: bool = False, frame_cache: Dict[str, Any] | None = None
) -> Dict[str, Any]:
    """Produce a complete validation result without persisting joined data."""
    workspace, left_source, right_source, left, right = _load_validation_inputs(relationship, frame_cache)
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
    left_id, right_id = left_source["source_id"], right_source["source_id"]
    active = _active_relationships(workspace["workspace_id"], relationship.get("relationship_id"))
    member_order = [item["source_id"] for item in workspace["sources"]]
    positions = {source_id: index for index, source_id in enumerate(member_order)}
    aliases = {item["source_id"]: item["alias"] for item in workspace["sources"]}

    def source_label(source: Dict[str, Any]) -> str:
        return aliases.get(source["source_id"]) or source.get("name") or "source"

    left_label, right_label = source_label(left_source), source_label(right_source)
    # Derive the grain this model would execute at once the proposal joins the
    # current active lookups. Validity never depends on import order or on
    # which table the workspace happened to mark as primary.
    semantic_graph = [
        item for item in active
        if item["execution_mode"] == "semantic" and item["cardinality"] != "many_to_many"
    ]
    if semantic and relationship["cardinality"] != "many_to_many":
        semantic_graph.append(relationship)
    grain = derive_grain(member_order, semantic_graph, workspace["primary_source_id"])
    distances = grain["lookup_distances"]
    grain_label = aliases.get(grain["grain_source_id"]) or "the analysis source"
    if semantic:
        cardinality = relationship["cardinality"]
        if cardinality == "one_to_one":
            # Either endpoint can be traversed; the one nearer the grain keeps its rows.
            left_distance, right_distance = distances.get(left_id), distances.get(right_id)
            closer_right = right_distance is not None and (left_distance is None or right_distance < left_distance)
            retained_side = "right" if closer_right else "left"
        else:
            retained_side = semantic_many_side(cardinality)
        retained_sides = [retained_side] if retained_side else []
        if cardinality != "many_to_many":
            if retained_sides == ["left"]:
                execution_message = (
                    f"Keep every {left_label} row and add {right_label} details where available. "
                    "Missing lookup values stay blank."
                )
            else:
                execution_message = (
                    f"Keep every {right_label} row and add {left_label} details where available. "
                    "Missing lookup values stay blank."
                )
            many_prefix = retained_side
            complete_rows = profile[f"{many_prefix}_row_count"] - profile[f"{many_prefix}_missing_rows"]
            matched_rows = complete_rows - profile[f"{many_prefix}_without_match_rows"]
            diagnostics.append(_diagnostic(
                "semantic_relationship_execution",
                "info",
                execution_message,
                "Save the relationship to apply this lookup in the active model.",
                retained_unmatched_sides=retained_sides,
                filter_direction=relationship["filter_direction"],
                analysis_grain_source_id=grain["grain_source_id"],
                analysis_grain_reason=grain["reason"],
                lookup_match_rate=round(matched_rows / complete_rows, 6) if complete_rows else 0.0,
            ))
            excluded = {item["source_id"]: item["reason"] for item in grain["excluded_sources"]}
            other_facts = [source_id for source_id, reason in excluded.items() if reason == "different_fact_grain"]
            in_component = left_id in grain["component_source_ids"]
            if in_component and other_facts:
                excluded_labels = ", ".join(aliases.get(source_id, source_id) for source_id in other_facts)
                diagnostics.append(_diagnostic(
                    "semantic_multiple_fact_grains",
                    "warning",
                    f"More than one repeating (fact) table shares a lookup. Analysis uses {grain_label} rows, "
                    f"so {excluded_labels} stays out of AI Chat and Analytics results instead of being duplicated.",
                    "Keep one fact path active, or analyze the other fact table in its own model.",
                    analysis_grain_source_id=grain["grain_source_id"],
                    excluded_source_ids=other_facts,
                ))
            elif not in_component:
                diagnostics.append(_diagnostic(
                    "semantic_relationship_not_connected",
                    "info",
                    f"{left_label} and {right_label} are not yet connected to the {grain_label} model.",
                    "Connect either table to the analysis model to include these fields in results.",
                    analysis_grain_source_id=grain["grain_source_id"],
                ))
    else:
        retained_sides = {
            "inner": [], "left": ["left"], "right": ["right"], "full": ["left", "right"],
        }[relationship["join_behavior"]]
        # Legacy merges execute anchored at the primary source, so their row
        # multiplication is measured from the endpoint already on that path.
        primary_id = workspace["primary_source_id"]
        edges = [(item["left_source_id"], item["right_source_id"]) for item in active]
        left_anchor = _has_path(edges, primary_id, left_id)
        right_anchor = _has_path(edges, primary_id, right_id)
        basis = "right" if right_anchor and not left_anchor else "left"
        profile["row_multiplication_basis"] = f"{basis}_source"
        profile["estimated_row_multiplication"] = profile[f"estimated_{basis}_fanout"]
    profile["retained_unmatched_sides"] = retained_sides
    if preview:
        left_unique, right_unique = profile["left_unique"], profile["right_unique"]
        profile["observed_cardinality"] = _observed_cardinality(left_unique, right_unique)
        unreachable = len(member_order) + 1

        def order_rank(is_unique: bool, source_id: str) -> tuple:
            # Canonical lookup order puts the repeating side first, then the
            # side nearer the analysis grain, then stable workspace order.
            return (not is_unique, -distances.get(source_id, unreachable), -positions[source_id])

        swap = order_rank(right_unique, right_id) > order_rank(left_unique, left_id)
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
    if profile["left_distinct_keys"] and profile["right_distinct_keys"] and not profile["matched_distinct_keys"]:
        diagnostics.append(
            _diagnostic(
                "relationship_keys_do_not_overlap",
                "warning",
                "No key value appears in both sources, so every lookup value would be blank.",
                "Check that the selected columns hold the same identifiers in both tables.",
            )
        )
    has_text_key = any(_dtype_family(left[field]) == "string" for field in left_fields)
    if has_text_key and (profile["left_unmatched_key_count"] or profile["right_unmatched_key_count"]):
        normalized_matches = _normalized_key_overlap(left, right, left_fields, right_fields)
        recovered = normalized_matches - profile["matched_distinct_keys"]
        smaller = min(profile["left_distinct_keys"], profile["right_distinct_keys"])
        if recovered >= max(1, int(round(0.05 * smaller))):
            diagnostics.append(
                _diagnostic(
                    "relationship_key_format_mismatch",
                    "warning",
                    "Some keys differ only by letter case or surrounding spaces, so they will not match.",
                    "Trim spaces and standardize letter case for the key columns, then validate again.",
                    exact_matched_keys=profile["matched_distinct_keys"],
                    normalized_matched_keys=normalized_matches,
                )
            )
    if profile["estimated_row_multiplication"] > ROW_MULTIPLICATION_WARNING:
        diagnostics.append(
            _diagnostic(
                "estimated_row_multiplication",
                "warning",
                "Repeated keys on both sides would multiply rows if these tables were joined.",
                "Review duplicate keys and grain, or model the link through a bridge table.",
                estimated_join_rows=profile["estimated_join_rows"],
                estimated_row_multiplication=profile["estimated_row_multiplication"],
                row_multiplication_basis=profile["row_multiplication_basis"],
                warning_threshold=ROW_MULTIPLICATION_WARNING,
            )
        )
    # Previews include graph safety too, so a proposal never looks activatable
    # in the editor and then fails on save.
    diagnostics.extend(_topology_diagnostics(relationship, active))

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


def evaluate_relationship_with_frames(
    relationship: Dict[str, Any],
    *,
    frame_cache: Dict[str, Any],
    preview: bool = False,
) -> Dict[str, Any]:
    """Evaluate a configured relationship against caller-supplied candidate dataframes."""
    return _evaluate_relationship(relationship, preview=preview, frame_cache=frame_cache)


def relationship_source_fingerprints(
    left_source: Dict[str, Any], right_source: Dict[str, Any]
) -> Dict[str, Any]:
    """Build the validation fingerprint snapshot binding a relationship to two sources."""
    return _source_fingerprints(left_source, right_source)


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


def _derivation_ancestors(source_ids: Iterable[str]) -> Dict[str, str]:
    """Map ancestor source IDs to the current member source ID derived from them."""
    ancestors: Dict[str, str] = {}
    with closing(get_db_connection()) as conn:
        for member_id in source_ids:
            current = member_id
            visited = {current}
            while True:
                row = conn.execute(
                    "SELECT lineage_json FROM saved_dataset_derivations WHERE source_id = ?",
                    (current,),
                ).fetchone()
                if not row or not row["lineage_json"]:
                    break
                parent_id = json.loads(row["lineage_json"]).get("parent_source_id")
                if not parent_id or parent_id in visited:
                    break
                visited.add(parent_id)
                ancestors.setdefault(parent_id, member_id)
                current = parent_id
    return ancestors


def _postgres_candidates(workspace: Dict[str, Any]) -> list[Dict[str, Any]]:
    """Suggest declared keys recorded with the snapshots, with no database connection."""
    candidates = {}
    fields_by_source = {}
    for member in workspace["sources"]:
        source = get_source(member["source_id"])
        if source is not None:
            fields_by_source[source["source_id"]] = {column["name"] for column in source["schema"]}
    ancestor_to_member = _derivation_ancestors(fields_by_source.keys())
    for fk_source_id, fk_fields in fields_by_source.items():
        locator = get_source_private_locator(fk_source_id) or {}
        for constraint in locator.get("postgres_foreign_keys", []):
            referenced_id = constraint["right_source_id"]
            if referenced_id not in fields_by_source:
                referenced_id = ancestor_to_member.get(referenced_id, referenced_id)
            referenced_fields = fields_by_source.get(referenced_id, set())
            pairs = constraint["field_pairs"]
            if any(pair["left_field"] not in fk_fields or pair["right_field"] not in referenced_fields for pair in pairs):
                continue
            # A foreign key is a lookup from the referencing rows to the unique
            # referenced key, so it is always proposed in canonical
            # many-to-one order. Activation no longer depends on which table
            # was imported as primary, so the suggestion cannot contradict it.
            left_id, right_id = fk_source_id, referenced_id
            cardinality = "many_to_one"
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
    frame_cache: Dict[str, Any] = {}
    if workspace["workspace_kind"] == "postgres":
        candidates = _postgres_candidates(workspace)
    else:
        candidates = _profiled_candidates(workspace, frame_cache)
    existing = list_persisted_relationships(workspace_id)
    for candidate in candidates:
        _attach_activation_check(candidate, existing, frame_cache)
    return candidates


def _pair_signature(left_id: str, right_id: str, pairs: list[Dict[str, str]]) -> frozenset:
    """Orientation-independent identity of a join between two sources."""
    return frozenset(
        frozenset(((left_id, pair["left_field"]), (right_id, pair["right_field"]))) for pair in pairs
    )


def _attach_activation_check(
    candidate: Dict[str, Any], existing: list[Dict[str, Any]], frame_cache: Dict[str, Any]
) -> None:
    """Run the real activation validator on a suggestion before it is shown.

    A suggestion carries the same verdict the save path would reach, so the
    model view never proposes a link that activation then refuses without
    explanation. A matching saved relationship is excluded from the graph
    check so it is not reported as its own competing path.
    """
    signature = _pair_signature(candidate["left_source_id"], candidate["right_source_id"], candidate["field_pairs"])
    match = next((
        item for item in existing
        if _pair_signature(item["left_source_id"], item["right_source_id"], item["field_pairs"]) == signature
    ), None)
    candidate["existing_relationship_id"] = match["relationship_id"] if match else None
    proposal = {
        "workspace_id": candidate["workspace_id"],
        "relationship_id": candidate["existing_relationship_id"],
        "left_source_id": candidate["left_source_id"],
        "right_source_id": candidate["right_source_id"],
        "field_pairs": candidate["field_pairs"],
        "cardinality": candidate["cardinality"],
        "execution_mode": "semantic",
        "join_behavior": None,
        "filter_direction": candidate["filter_direction"],
    }
    try:
        result = _evaluate_relationship(proposal, frame_cache=frame_cache)
    except SourceRelationshipError as exc:
        candidate["activation_check"] = {"validation_state": "unavailable", "blocking_codes": [exc.code], "warning_codes": []}
        return
    candidate["activation_check"] = {
        "validation_state": result["validation_state"],
        "blocking_codes": [item["code"] for item in result["diagnostics"] if item["severity"] == "error"],
        "warning_codes": [item["code"] for item in result["diagnostics"] if item["severity"] == "warning"],
    }


def _singular_tokens(name: str) -> set[str]:
    """Entity names a table could be referenced by (orders -> order, categories -> category)."""
    base = re.sub(r"\.(csv|tsv|txt|json|xlsx?|parquet|table)$", "", str(name or "").lower())
    base = base.rsplit(".", 1)[-1]
    normalized = _normalized_field_name(base)
    tokens = {normalized}
    if normalized.endswith("ies"):
        tokens.add(normalized[:-3] + "y")
    elif normalized.endswith(("sses", "xes", "ches", "shes")):
        tokens.add(normalized[:-2])
    elif normalized.endswith("s"):
        tokens.add(normalized[:-1])
    return {token for token in tokens if token}


def _name_matched_fields(
    left: pd.DataFrame, right: pd.DataFrame, left_names: set[str], right_names: set[str]
) -> list[tuple[str, str, str]]:
    """Pair columns by identical normalized names or the ``<entity>_id`` -> ``id`` convention."""
    pairs = []
    right_by_name = {_normalized_field_name(str(field)): str(field) for field in right.columns}
    left_by_name = {_normalized_field_name(str(field)): str(field) for field in left.columns}
    for normalized, left_field in left_by_name.items():
        if normalized in right_by_name:
            pairs.append((left_field, right_by_name[normalized], "field_name_match"))
    for this_by_name, other_by_name, other_names, flipped in (
        (left_by_name, right_by_name, right_names, False), (right_by_name, left_by_name, left_names, True),
    ):
        other_id = other_by_name.get("id")
        if not other_id:
            continue
        for entity in other_names:
            this_field = this_by_name.get(f"{entity}id")
            if this_field and _normalized_field_name(this_field) not in other_by_name:
                pairs.append((other_id, this_field, "foreign_key_naming") if flipped else (this_field, other_id, "foreign_key_naming"))
    return list(dict.fromkeys(pairs))


def _profiled_candidates(workspace: Dict[str, Any], frame_cache: Dict[str, Any]) -> list[Dict[str, Any]]:
    """Profile compatible column names into lookup proposals for file-based workspaces."""
    workspace_id = workspace["workspace_id"]
    candidates = []
    members = workspace["sources"]
    for left_member, right_member in combinations(members, 2):
        left_source = get_source(left_member["source_id"])
        right_source = get_source(right_member["source_id"])
        try:
            frames = []
            for member in (left_member, right_member):
                if member["source_id"] not in frame_cache:
                    frame_cache[member["source_id"]] = load_datahub_dataset(member["source_id"])["dataframe"]
                frames.append(frame_cache[member["source_id"]])
        except Exception as exc:
            raise SourceRelationshipError(
                "source_unavailable", "A workspace source could not be profiled for candidates."
            ) from exc
        left, right = frames
        left_names = _singular_tokens(left_member.get("alias")) | _singular_tokens(left_source.get("name"))
        right_names = _singular_tokens(right_member.get("alias")) | _singular_tokens(right_source.get("name"))
        for left_field, right_field, match_kind in _name_matched_fields(left, right, left_names, right_names):
            if _dtype_family(left[left_field]) != _dtype_family(right[right_field]):
                continue
            profile = _profile_keys(left, right, [left_field], [right_field])
            if not profile["matched_distinct_keys"]:
                continue
            if not profile["left_unique"] and not profile["right_unique"]:
                # Repeating keys on both sides cannot be a lookup; proposing
                # it would contradict activation, which blocks many-to-many.
                continue
            # Canonical order: repeating side first, then workspace order.
            flip = profile["left_unique"] and not profile["right_unique"]
            many_source, one_source = (right_source, left_source) if flip else (left_source, right_source)
            many_field, one_field = (right_field, left_field) if flip else (left_field, right_field)
            many_prefix = "right" if flip else "left"
            cardinality = "one_to_one" if profile["left_unique"] and profile["right_unique"] else "many_to_one"
            complete_many = profile[f"{many_prefix}_row_count"] - profile[f"{many_prefix}_missing_rows"]
            # Referential integrity: the share of repeating rows that find their lookup.
            integrity = 1.0 - profile[f"{many_prefix}_without_match_rows"] / max(complete_many, 1)
            matched_ratio = 1.0 - max(profile["left_unmatched_rate"], profile["right_unmatched_rate"])
            confidence = 0.45 + 0.45 * integrity + (0.1 if match_kind == "field_name_match" else 0.05)
            identity = json.dumps(
                [workspace_id, many_source["source_id"], many_field, one_source["source_id"], one_field],
                separators=(",", ":"),
            )
            candidates.append(
                {
                    "candidate_id": f"cand_{sha256(identity.encode('utf-8')).hexdigest()[:24]}",
                    "workspace_id": workspace_id,
                    "left_source_id": many_source["source_id"],
                    "right_source_id": one_source["source_id"],
                    "field_pairs": [{"left_field": many_field, "right_field": one_field}],
                    "cardinality": cardinality,
                    "execution_mode": "semantic",
                    "filter_direction": SEMANTIC_FILTER_DIRECTIONS[cardinality],
                    "is_active": False,
                    "is_suggested": True,
                    "is_confirmed": False,
                    "confidence": round(max(0.0, min(1.0, confidence)), 6),
                    "evidence": {
                        "field_name_match": match_kind == "field_name_match",
                        "match_kind": match_kind,
                        "type_family": _dtype_family(left[left_field]),
                        "matched_key_ratio": round(matched_ratio, 6),
                        "referential_integrity": round(integrity, 6),
                        "left_unique": profile["right_unique" if flip else "left_unique"],
                        "right_unique": profile["left_unique" if flip else "right_unique"],
                    },
                    "explanation": "Column names, compatible types, and overlapping keys support this proposal but do not prove that the fields identify the same entity.",
                    "confirmation_required": True,
                }
            )
    return sorted(candidates, key=lambda item: (-item["confidence"], item["candidate_id"]))
