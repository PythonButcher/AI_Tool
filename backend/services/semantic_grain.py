"""Derive the analysis grain of a semantic relationship model.

A semantic relationship is a lookup. Rows on its "many" endpoint keep their
grain and receive at most one row from the unique endpoint. A model built from
such lookups is executable from one source, the *grain*, when every
relationship on every path away from that source is traversed from its many
side toward its unique side. One-to-one links can be traversed either way.

The graph determines eligible roots. The workspace primary and membership
order break ties consistently across validation, resolution and execution.

Example (star schema with a snowflake branch)::

    orders --N:1--> customers --N:1--> regions
       \\--N:1--> products

``orders`` is the only source from which every edge is a lookup, so it is the
grain even when ``customers`` was imported as the workspace primary source.

Example (two fact tables sharing a dimension, a "galaxy")::

    sales --N:1--> customers <--N:1-- budget

No single source reaches every other source through lookups. Flattening
``budget`` onto ``sales`` rows would duplicate budget rows, so the engine keeps
one fact path (the one containing the preferred source, then the larger star)
and reports the other fact table as excluded instead of silently multiplying.
"""

from __future__ import annotations

from collections import deque
from typing import Any, Dict, Iterable, Sequence


GRAIN_REASONS = {
    "workspace_primary": "The workspace primary source reaches every connected source through lookups.",
    "fact_root": "This source is the repeating (fact) side that reaches every connected source through lookups.",
    "largest_fact_path": (
        "Several fact sources share a lookup. Analysis uses the fact path that contains the "
        "workspace primary source and the most connected sources."
    ),
}


def lookup_endpoints(relationship: Dict[str, Any]) -> tuple[str, str] | None:
    """Return ``(many_source_id, unique_source_id)`` for a directed lookup.

    One-to-one and many-to-many relationships have no single lookup direction
    and return ``None``.
    """
    cardinality = relationship.get("cardinality")
    left_id, right_id = relationship["left_source_id"], relationship["right_source_id"]
    if cardinality == "many_to_one":
        return left_id, right_id
    if cardinality == "one_to_many":
        return right_id, left_id
    return None


def is_lookup_traversal(relationship: Dict[str, Any], from_source_id: str) -> bool:
    """Whether stepping across ``relationship`` from ``from_source_id`` preserves row grain."""
    cardinality = relationship.get("cardinality")
    if cardinality == "one_to_one":
        return True
    endpoints = lookup_endpoints(relationship)
    return endpoints is not None and endpoints[0] == from_source_id


def _adjacency(relationships: Iterable[Dict[str, Any]]) -> Dict[str, list[tuple[str, Dict[str, Any]]]]:
    adjacency: Dict[str, list[tuple[str, Dict[str, Any]]]] = {}
    for relationship in relationships:
        left_id, right_id = relationship["left_source_id"], relationship["right_source_id"]
        adjacency.setdefault(left_id, []).append((right_id, relationship))
        adjacency.setdefault(right_id, []).append((left_id, relationship))
    return adjacency


def connected_component(start: str, relationships: Sequence[Dict[str, Any]]) -> set[str]:
    """Return every source reachable from ``start`` while ignoring direction."""
    adjacency = _adjacency(relationships)
    seen = {start}
    pending = [start]
    while pending:
        node = pending.pop()
        for neighbor, _ in adjacency.get(node, ()):
            if neighbor not in seen:
                seen.add(neighbor)
                pending.append(neighbor)
    return seen


def lookup_distances(start: str, relationships: Sequence[Dict[str, Any]]) -> Dict[str, int]:
    """Breadth-first hop counts for sources reachable from ``start`` through lookups only."""
    adjacency = _adjacency(relationships)
    distances = {start: 0}
    queue = deque([start])
    while queue:
        node = queue.popleft()
        for neighbor, relationship in adjacency.get(node, ()):
            if neighbor in distances or not is_lookup_traversal(relationship, node):
                continue
            distances[neighbor] = distances[node] + 1
            queue.append(neighbor)
    return distances


def infer_primary_source(
    row_counts: dict[str, int], relationships: Sequence[Dict[str, Any]]
) -> str:
    """Choose an initial anchor from source evidence before a workspace has a primary."""
    def score(source_id: str) -> tuple[int, int, str]:
        # A lookup path adds dimensions without expanding the candidate's rows.
        coverage = len(lookup_distances(source_id, relationships))
        return (-coverage, -row_counts[source_id], source_id)

    return min(row_counts, key=score)


def derive_grain(
    source_ids: Sequence[str],
    relationships: Sequence[Dict[str, Any]],
    preferred_source_id: str | None,
) -> Dict[str, Any]:
    """Choose the analysis grain and the sources it can execute without row multiplication.

    ``source_ids`` is the ordered candidate set (workspace membership order),
    ``relationships`` must be acyclic semantic lookups among them, and
    ``preferred_source_id`` is normally the workspace primary source. The
    preferred source wins whenever it is a complete lookup root.
    """
    ordered = list(dict.fromkeys(source_ids))
    if not ordered:
        raise ValueError("derive_grain requires at least one source.")
    position = {source_id: index for index, source_id in enumerate(ordered)}
    anchor = preferred_source_id if preferred_source_id in position else ordered[0]
    edges = [
        item for item in relationships
        if item["left_source_id"] in position and item["right_source_id"] in position
    ]
    component = connected_component(anchor, edges)

    def score(candidate: str) -> tuple:
        closure = lookup_distances(candidate, edges)
        return (anchor in closure, len(closure), candidate == anchor, -position[candidate])

    grain = max(component, key=score)
    distances = lookup_distances(grain, edges)
    included = [source_id for source_id in ordered if source_id in distances]
    excluded = [
        {
            "source_id": source_id,
            "reason": "different_fact_grain" if source_id in component else "not_connected",
        }
        for source_id in ordered
        if source_id not in distances
    ]
    if grain == anchor and len(distances) == len(component):
        reason = "workspace_primary"
    elif len(distances) == len(component):
        reason = "fact_root"
    else:
        reason = "largest_fact_path"
    return {
        "grain_source_id": grain,
        "preferred_source_id": anchor,
        "included_source_ids": included,
        "excluded_sources": excluded,
        "component_source_ids": [source_id for source_id in ordered if source_id in component],
        "lookup_distances": distances,
        "reason": reason,
        "explanation": GRAIN_REASONS[reason],
    }
