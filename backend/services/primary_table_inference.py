"""Recommend model subjects from projected rows and relationship evidence."""

from dataclasses import dataclass
from typing import Sequence

import pandas as pd
from pandas.api.types import is_datetime64_any_dtype, is_numeric_dtype, is_bool_dtype

from backend.services.source_relationships import (
    _dtype_family, _normalized_field_name, _profile_keys, _singular_tokens,
)


TableIdentity = tuple[str, str]
Fields = tuple[str, ...]


@dataclass(frozen=True)
class ModelTable:
    identity: TableIdentity
    frame: pd.DataFrame
    primary_key: Fields = ()
    unique_keys: tuple[Fields, ...] = ()
    # An authoritative caller may name its subject grain. Inferred dataset
    # labels and workspace display names are not semantic declarations.
    subject_grain: Fields = ()


@dataclass(frozen=True, order=True)
class ModelLink:
    source: TableIdentity
    target: TableIdentity
    local: Fields
    remote: Fields
    validated: bool = True


def qualified(identity: TableIdentity) -> dict[str, str]:
    return {"schema": identity[0], "table": identity[1]}


def _key_profile(frame: pd.DataFrame, fields: Fields) -> dict:
    if not set(fields).issubset(frame.columns):
        return {"state": "unprojected", "missing_rows": None, "distinct_keys": None}
    keys = frame.loc[:, list(fields)]
    complete = keys.dropna()
    missing = len(keys) - len(complete)
    distinct = len(complete.drop_duplicates())
    if keys.empty:
        state = "empty"
    elif missing:
        state = "incomplete"
    elif distinct < len(keys):
        state = "repeated"
    else:
        state = "verified"
    return {"state": state, "missing_rows": missing, "distinct_keys": distinct}


def _identity_profiles(table: ModelTable) -> list[dict]:
    definitions = {}
    for kind, keys in (
        ("declared_subject", (table.subject_grain,)),
        ("primary_key", (table.primary_key,)),
        ("unique_constraint", sorted(table.unique_keys)),
    ):
        for fields in keys:
            if fields:
                definitions.setdefault(fields, kind)
    # A conventional identifier is only a candidate until the values verify
    # it. Avoid treating every uniquely valued date, measure, or FK as grain.
    if not definitions:
        tokens = {"id", *(f"{token}id" for token in _singular_tokens(table.identity[1]))}
        conventional = [field for field in table.frame if _normalized_field_name(field) in tokens]
        id_like = [field for field in table.frame if field.lower().endswith("_id")]
        if not conventional and len(id_like) == 1:
            conventional = id_like
        definitions.update({(field,): "observed_identifier" for field in sorted(conventional)})
    return [{"fields": [field for field in fields if field in table.frame], "kind": kind,
             **_key_profile(table.frame, fields)}
            for fields, kind in definitions.items()]


def _observed_links(source: ModelTable, target: ModelTable, target_keys: list[dict]):
    source_fields: dict[str, list[str]] = {}
    for field in source.frame:
        source_fields.setdefault(_normalized_field_name(field), []).append(field)
    for key in target_keys:
        if key["state"] != "verified":
            continue
        local = []
        for field in key["fields"]:
            token = _normalized_field_name(field)
            names = [token] if token != "id" else [f"{name}id" for name in _singular_tokens(target.identity[1])]
            matches = {field for name in names for field in source_fields.get(name, ())}
            if len(matches) == 1:
                local.append(matches.pop())
        if len(local) == len(set(local)) == len(key["fields"]):
            yield ModelLink(source.identity, target.identity, tuple(local), tuple(key["fields"]))


def _link_profile(link: ModelLink, left: pd.DataFrame, right: pd.DataFrame, declared: bool) -> dict:
    evidence = {
        "source": qualified(link.source), "target": qualified(link.target),
        "local_fields": [field for field in link.local if field in left],
        "remote_fields": [field for field in link.remote if field in right],
        "kind": "declared_foreign_key" if declared else "profiled_field_match",
        "cardinality": None, "usable_for_join": False,
    }
    if not set(link.local).issubset(left) or not set(link.remote).issubset(right):
        return {**evidence, "state": "metadata_only" if link.validated else "weak"}
    if any(_dtype_family(left[l]) != _dtype_family(right[r]) for l, r in zip(link.local, link.remote)):
        return {**evidence, "state": "incompatible_types"}
    profile = _profile_keys(left, right, list(link.local), list(link.remote))
    remote_unique = profile["right_unique"] and not profile["right_missing_rows"]
    cardinality = ("one_to_one" if profile["left_unique"] else "many_to_one") if remote_unique else None
    complete_overlap = profile["matched_distinct_keys"] and not profile["left_unmatched_key_count"]
    trustworthy = remote_unique and complete_overlap and (
        (declared and link.validated)
        or (profile["matched_distinct_keys"] >= 2 and profile["left_null_rate"] <= 0.5)
    )
    return {
        **evidence, "state": "verified" if trustworthy else "weak",
        "cardinality": cardinality if trustworthy else None,
        "usable_for_join": bool(trustworthy),
        "matched_distinct_keys": profile["matched_distinct_keys"],
        "unmatched_distinct_keys": profile["left_unmatched_key_count"],
        "missing_source_rows": profile["left_missing_rows"],
    }


def _attributes(table: ModelTable, excluded: set[str]) -> tuple[list[str], list[str], list[str]]:
    dimensions, measures, times = [], [], []
    for field in sorted(set(table.frame) - excluded):
        column = table.frame[field]
        if column.nunique() < 2 or field.lower().endswith("_id"):
            continue
        if is_datetime64_any_dtype(column):
            times.append(field)
        elif is_numeric_dtype(column) and not is_bool_dtype(column):
            measures.append(field)
        else:
            dimensions.append(field)
    return dimensions, measures, times


def _in_cycle(start: TableIdentity, outgoing: dict[TableIdentity, set[TableIdentity]]) -> bool:
    seen = set()
    pending = list(outgoing[start])
    while pending:
        current = pending.pop()
        if current == start:
            return True
        if current not in seen:
            seen.add(current)
            pending.extend(outgoing[current])
    return False


def recommend_primary_table(tables: Sequence[ModelTable], declared_links: Sequence[ModelLink] = ()) -> dict:
    """Return qualified candidates in identity order, with no persistence or join side effects."""
    models = {table.identity: table for table in tables}
    if not tables or len(models) != len(tables):
        raise ValueError("Primary recommendation requires distinct qualified tables.")
    identities = sorted(models)
    keys = {identity: _identity_profiles(models[identity]) for identity in identities}
    links = {(link.source, link.target, link.local, link.remote): (link, True)
             for link in declared_links if link.source in models and link.target in models
             and link.source != link.target}
    for source in identities:
        for target in identities:
            if source != target:
                for link in _observed_links(models[source], models[target], keys[target]):
                    links.setdefault((source, target, link.local, link.remote), (link, False))
    evidence = {identity: [] for identity in identities}
    incoming = {identity: set() for identity in identities}
    outgoing = {identity: set() for identity in identities}
    foreign_fields = {identity: set() for identity in identities}
    one_to_one_pairs = set()
    identifying_parents = {identity: set() for identity in identities}
    identity_only_references = set()
    for link, declared in sorted(links.values()):
        source, target = link.source, link.target
        profile = _link_profile(link, models[source].frame, models[target].frame, declared)
        evidence[source].append(profile)
        evidence[target].append(profile)
        if declared or profile["usable_for_join"]:
            foreign_fields[source].update(link.local)
        if profile["state"] == "metadata_only" and set(models[target].frame) == set(link.remote) and any(
            key["state"] == "verified" and set(key["fields"]) == set(link.remote) for key in keys[target]
        ):
            identity_only_references.add(target)
        if profile["cardinality"] == "one_to_one":
            one_to_one_pairs.add(tuple(sorted((source, target))))
        if profile["cardinality"] == "many_to_one":
            incoming[target].add(source)
            outgoing[source].add(target)
            if any(key["state"] == "verified" and set(link.local) < set(key["fields"]) for key in keys[source]):
                identifying_parents[source].add(target)

    # A repeating link establishes a direction for the pair even if another
    # foreign key to the same lookup happens to be unique in the snapshot.
    symmetric = {identity for left, right in one_to_one_pairs
                 if right not in outgoing[left] and left not in outgoing[right]
                 for identity in (left, right)}
    attributes = {
        identity: _attributes(models[identity], foreign_fields[identity] |
                              {field for key in keys[identity] for field in key["fields"]})
        for identity in identities
    }
    bridges = {
        identity for identity in identities
        if len(outgoing[identity]) >= 2 and not any(attributes[identity]) and any(
            key["state"] == "verified" and set(key["fields"]) == foreign_fields[identity] for key in keys[identity]
        )
    }
    candidates = {}
    descriptive_lookup_leaves = set()
    dated_descriptive_facts = set()
    for identity in identities:
        model = models[identity]
        dimensions, measures, times = attributes[identity]
        identifying_children = {child for child in incoming[identity] - bridges if identity in identifying_parents[child]}
        verified = any(key["state"] == "verified" for key in keys[identity])
        subject = any(key["state"] == "verified" and key["kind"] == "declared_subject" for key in keys[identity])
        descriptive_leaf = (verified and bool(incoming[identity] - bridges) and not outgoing[identity]
                            and identity not in symmetric and not (measures or times or identifying_children))
        independent_attributes = (bool(dimensions or times) and len(dimensions) + len(measures) + len(times) >= 2)
        role, reason = "unknown", "insufficient_grain_evidence"
        if subject:
            role, reason = "subject", "declared_subject_grain"
        elif _in_cycle(identity, outgoing):
            reason = "cyclic_relationships"
        elif identity in bridges:
            role, reason = "bridge", "grain_composed_of_foreign_keys"
        elif incoming[identity] and incoming[identity] <= bridges and not outgoing[identity]:
            reason = "bridge_endpoint_grain"
        elif descriptive_leaf:
            if len(dimensions) <= 1:
                role, reason = "reference", "compact_attributes_on_unique_side"
            else:
                descriptive_lookup_leaves.add(identity)
        elif verified and incoming[identity] and (
            (outgoing[identity] and independent_attributes)
            or identifying_children
        ):
            role, reason = "subject", "independent_parent_grain"
        elif outgoing[identity] and (verified or measures or times):
            role, reason = "fact", "rows_enriched_by_verified_lookup"
            if verified and dimensions and times:
                dated_descriptive_facts.add(identity)
        elif identity in symmetric:
            reason = "one_to_one_grains"
        elif identity in identity_only_references:
            # Projected identity alone can be a reference. The omitted link
            # remains metadata and never becomes an executable relationship.
            role, reason = "reference", "identity_only_declared_reference"
        candidates[identity] = {
            **qualified(identity), "role": role, "reason_codes": [reason],
            "grain_evidence": {"row_count": len(model.frame), "keys": keys[identity],
                               "dimension_fields": dimensions, "measure_fields": measures,
                               "temporal_fields": times, "relationships": evidence[identity]},
        }

    subjects = {identity for identity in identities if candidates[identity]["role"] == "subject"}
    lookup_consumers = subjects | dated_descriptive_facts
    for identity in descriptive_lookup_leaves:
        if incoming[identity] <= lookup_consumers:
            candidates[identity].update(role="reference", reason_codes=["descriptive_lookup_of_established_grain"])

    for identity in identities:
        candidate = candidates[identity]
        parents = {target for target in outgoing[identity] if candidates[target]["role"] != "reference"}
        if candidate["role"] == "fact" and len(parents) == 1 and parents <= subjects:
            candidate.update(role="detail", reason_codes=["dependent_on_subject_grain"])

    authoritative = [identity for identity in identities
                     if candidates[identity]["reason_codes"] == ["declared_subject_grain"]]
    viable = authoritative or [identity for identity in identities
                               if candidates[identity]["role"] not in {"reference", "detail", "bridge"}]
    winner = identities[0] if len(identities) == 1 else viable[0] if len(viable) == 1 else None
    if len(identities) == 1:
        candidates[winner]["reason_codes"].append("only_selected_table")
    return {"status": "recommended" if winner else "requires_choice",
            "recommended_table": qualified(winner) if winner else None,
            "candidates": list(candidates.values())}
