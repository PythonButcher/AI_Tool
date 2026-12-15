"""Model subjects, independent facts, and boundaries of automatic selection."""

from itertools import permutations

import pandas as pd
import pytest

from backend.services.primary_table_inference import ModelLink, ModelTable, qualified, recommend_primary_table


def model(name, fields, *, schema="s", key=("id",), subject=()):
    return ModelTable((schema, name), pd.DataFrame(fields), key, subject_grain=subject)


def link(child, parent, local=("parent",), remote=("id",), *, validated=True):
    return ModelLink(child.identity, parent.identity, local, remote, validated)


def star(*, rich=False):
    lookup = model("regions", {"id": [1, 2, 3, 4], "label": ["A", "B", "C", "D"]})
    rows = {"id": [10, 20, 30], "parent": [1, 1, 2]}
    if rich:
        rows.update(notes=["A", "B", "C"], opened_at=pd.date_range("2026-01-01", periods=3))
    subject = model("records", rows)
    return subject, lookup, link(subject, lookup)


def assert_roles(tables, links, winner, *roles):
    result = recommend_primary_table(tables, links)
    assert result["status"] == ("recommended" if winner else "requires_choice")
    assert result["recommended_table"] == (qualified(winner.identity) if winner else None)
    actual = {(row["schema"], row["table"]): row for row in result["candidates"]}
    assert {identity: row["role"] for identity, row in actual.items()} == {
        table.identity: role for table, role in zip(tables, roles, strict=True)
    }
    return result


def test_single_source_without_identity_is_a_usable_model():
    notes = model("notes", {"body": ["Hi", "Bye"]}, key=())
    result = assert_roles([notes], [], notes, "unknown")
    assert "only_selected_table" in result["candidates"][0]["reason_codes"]


def test_composite_link_preserves_exact_integer_keys_alongside_float_fields():
    first = 2**53
    target = model("locations", {"code": [first, first + 1], "fraction": [0.5, 0.5]}, key=("code", "fraction"))
    source = model("events", {"id": [11, 12, 13], "parent": [first, first, first + 1], "offset": [0.5, 0.5, 0.5]})
    relation = link(source, target, ("parent", "offset"), ("code", "fraction"))
    result = assert_roles([source, target], [relation], source, "fact", "reference")
    observed, = result["candidates"][0]["grain_evidence"]["relationships"]
    assert observed["matched_distinct_keys"] == 2


def test_factless_fact_beats_larger_reference():
    fact, lookup, relation = star()
    assert_roles([fact, lookup], [relation], fact, "fact", "reference")


def test_child_measure_does_not_displace_independently_described_parent():
    parent, lookup, relation = star(rich=True)
    child = model("events", {"id": [5, 6, 7], "parent": [10, 10, 20], "amount": [20, 5, 9]})
    assert_roles([parent, child, lookup], [relation, link(child, parent)], parent, "subject", "detail", "reference")


def test_identifying_composite_child_is_detail_even_without_subject_measures():
    parent = model("shipments", {"id": [1, 2], "label": ["one", "two"]})
    child = model("packages", {"parent": [1, 1, 2], "position": [1, 2, 1]}, key=("parent", "position"))
    assert_roles([parent, child], [link(child, parent)], parent, "subject", "detail")


def test_chained_reference_with_one_label_stays_viable_when_it_describes_another_lookup():
    fact, district, relation = star()
    district.frame["parent"] = [8, 8, 9, 9]
    state = model("states", {"id": [8, 9], "label": ["A", "B"]})
    assert_roles([fact, district, state], [relation, link(district, state)], None, "fact", "fact", "reference")


def test_declared_subject_takes_precedence_over_an_independent_fact():
    events, lookup, relation = star()
    contract = model("policies", {"code": ["M", "N"]}, key=(), subject=("code",))
    result = assert_roles([events, lookup, contract], [relation], contract, "fact", "reference", "subject")
    assert [row["reason_codes"] for row in result["candidates"] if row["table"] == "policies"] == [["declared_subject_grain"]]


def test_observed_entity_key_naming_and_value_overlap_support_a_view_lookup():
    stations = model("stations", {"id": [1, 2], "label": ["Alpha", "Beta"]}, key=())
    readings = model("readings", {"reading_id": [3, 4, 5], "station_id": [1, 1, 2]}, key=())
    result = assert_roles([stations, readings], [], readings, "reference", "fact")
    assert result["candidates"][0]["grain_evidence"]["relationships"][0]["kind"] == "profiled_field_match"


def test_observed_fact_without_row_identity_can_still_use_a_verified_lookup():
    library = model("branches", {"id": [1, 2], "label": ["A", "B"]})
    loans = model("loans", {"branch_id": [1, 1, 2], "duration": [9, 12, 4]}, key=())
    assert_roles([loans, library], [], loans, "fact", "reference")


def test_qualified_tables_with_same_local_name_remain_distinct():
    left = model("entries", {"id": [11, 12, 13], "parent": [1, 1, 2]}, schema="work")
    right = model("entries", {"id": [1, 2]}, schema="reference")
    assert_roles([left, right], [link(left, right)], left, "fact", "reference")


def test_qualified_names_containing_dots_are_not_split():
    subject = model("b.c", {"id": [10, 20, 30], "parent": [1, 1, 2]}, schema="a")
    reference = model("c", {"id": [1, 2]}, schema="a.b")
    assert_roles([reference, subject], [link(subject, reference)], subject, "reference", "fact")


def test_reference_can_be_looked_up_from_a_text_only_subject():
    docs, languages, relation = star()
    docs.frame["abstract"] = ["Results", "Methods", "Notes"]
    assert_roles([docs, languages], [relation], docs, "fact", "reference")


def test_reference_shape_without_relationship_is_not_enough_to_exclude_it():
    facts, lookup, _ = star()
    assert_roles([facts, lookup], [], None, "unknown", "unknown")


def test_bridge_grain_is_the_combination_of_its_two_foreign_keys():
    people = model("people", {"id": [1, 2]})
    groups = model("groups", {"id": [3, 4]})
    membership = model("membership", {"person": [1, 1, 2], "group": [3, 4, 4]}, key=("person", "group"))
    assert_roles([membership, people, groups], [link(membership, people, ("person",)), link(membership, groups, ("group",))],
                 None, "bridge", "unknown", "unknown")


def test_associative_rows_with_their_own_event_measure_are_a_fact():
    people = model("people", {"id": [1, 2]})
    rooms = model("rooms", {"id": [3, 4]})
    usage = model("usage", {"id": [7, 8, 9], "person": [1, 1, 2], "room": [3, 4, 4], "minutes": [90, 45, 30]})
    assert_roles([usage, people, rooms], [link(usage, people, ("person",)), link(usage, rooms, ("room",))],
                 usage, "fact", "reference", "reference")


def test_two_independent_dimensions_can_establish_subject_without_a_timestamp():
    parent, lookup, relation = star()
    parent.frame["region_note"] = ["x", "y", "z"]
    parent.frame["category"] = ["First", "Second", "Second"]
    child = model("records_log", {"id": [5, 6, 7], "parent": [10, 10, 20], "count": [20, 5, 9]})
    assert_roles([parent, child, lookup], [relation, link(child, parent)], parent, "subject", "detail", "reference")


def test_boolean_variation_is_dimension_evidence_and_never_a_measure():
    parent, lookup, relation = star()
    parent.frame["enabled"] = [True, False, True]
    result = assert_roles([parent, lookup], [relation], parent, "fact", "reference")
    evidence = next(row["grain_evidence"] for row in result["candidates"] if row["table"] == "records")
    assert evidence["dimension_fields"] == ["enabled"] and evidence["measure_fields"] == []


def test_one_nullable_source_foreign_key_does_not_hide_a_declared_lookup():
    parent, lookup, relation = star()
    parent.frame["parent"] = [1, 1, None]
    assert_roles([parent, lookup], [relation], parent, "fact", "reference")


def test_declared_foreign_key_can_link_to_an_alternate_unique_key():
    lookup = model("locations", {"id": [1, 2], "code": ["AA", "BB"], "label": ["Left", "Right"]})
    lookup = ModelTable(lookup.identity, lookup.frame, lookup.primary_key, (("code",),))
    fact = model("orders", {"id": [7, 8, 9], "destination": ["AA", "AA", "BB"]})
    assert_roles([fact, lookup], [link(fact, lookup, ("destination",), ("code",))], fact, "fact", "reference")


def test_metadata_only_link_with_unprojected_target_key_cannot_pick_a_subject():
    fact = model("orders", {"id": [7, 8, 9], "destination": ["AA", "AA", "BB"]})
    target = model("locations", {"label": ["Left", "Right"]}, key=("code",))
    assert_roles([fact, target], [link(fact, target, ("destination",), ("code",))], None, "unknown", "unknown")


def test_sparse_parent_and_detail_stay_competing_grains():
    parent, lookup, relation = star()
    child = model("movements", {"id": [5, 6, 7], "parent": [10, 10, 20], "quantity": [20, 5, 9]})
    assert_roles([parent, child, lookup], [relation, link(child, parent)], None, "fact", "fact", "reference")


def test_independent_facts_sharing_a_lookup_are_not_ranked_by_size():
    first, lookup, relation = star()
    second = model("budget", {"id": [5, 6, 7, 8], "parent": [1, 1, 2, 2], "amount": [20, 5, 9, 50]})
    assert_roles([first, second, lookup], [relation, link(second, lookup)], None, "fact", "fact", "reference")


def test_one_to_one_pair_is_symmetric():
    person = model("person", {"id": [10, 20], "name": ["A", "B"]})
    profile = model("profile", {"id": [1, 2], "parent": [10, 20], "department": ["A", "B"]})
    result = assert_roles([person, profile], [link(profile, person)], None, "unknown", "unknown")
    assert all(row["reason_codes"] == ["one_to_one_grains"] for row in result["candidates"])


def test_cycle_has_no_preferred_subject():
    left = model("left", {"id": [1, 2, 3], "parent": [1, 1, 2]})
    right = model("right", {"id": [1, 2, 3], "parent": [1, 1, 2]})
    result = assert_roles([left, right], [link(left, right), link(right, left)], None, "unknown", "unknown")
    assert all(row["reason_codes"] == ["cyclic_relationships"] for row in result["candidates"])


def test_apparent_foreign_key_with_one_matching_value_is_weak():
    fact = model("entries", {"id": [11, 12, 13], "region_id": [1, 1, 1]})
    region = model("regions", {"id": [1, 2], "label": ["A", "B"]})
    assert_roles([fact, region], [], None, "unknown", "unknown")


def test_same_generic_id_does_not_create_a_relationship():
    alpha = model("alpha", {"id": [1, 2], "cost": [5, 8]})
    beta = model("beta", {"id": [1, 2], "total": [10, 11]})
    result = assert_roles([alpha, beta], [], None, "unknown", "unknown")
    assert all(not row["grain_evidence"]["relationships"] for row in result["candidates"])


def test_lone_large_table_does_not_beat_a_disconnected_small_table():
    first = model("facts", {"id": range(100), "amount": range(500, 600)})
    second = model("second", {"id": [1], "amount": [15]})
    assert_roles([first, second], [], None, "unknown", "unknown")


def test_empty_table_cannot_validate_observed_join_overlap():
    first = model("entries", {"id": [1, 2, 3], "parent": [1, 1, 2]})
    empty = model("lookup", {"id": pd.Series([], dtype=int)})
    assert_roles([first, empty], [link(first, empty)], None, "unknown", "unknown")


def test_conflicting_authoritative_subject_declarations_require_choice():
    first = model("a", {"code": [1, 2]}, key=(), subject=("code",))
    second = model("b", {"code": [5, 6]}, key=(), subject=("code",))
    assert_roles([first, second], [], None, "subject", "subject")


def test_repeated_declared_subject_grain_is_not_authoritative():
    first = model("a", {"code": [1, 1]}, key=(), subject=("code",))
    second = model("b", {"id": [5, 6]})
    assert_roles([first, second], [], None, "unknown", "unknown")


def test_unvalidated_constraint_requires_observed_evidence():
    a = model("events", {"id": [10, 11], "parent": [1, 1]})
    b = model("targets", {"id": [1, 2]})
    assert_roles([a, b], [link(a, b, validated=False)], None, "unknown", "unknown")


def test_normalized_column_name_collision_does_not_choose_a_fk():
    a = model("events", {"id": [10, 11, 12], "target_id": [1, 1, 2], "TargetId": [2, 2, 1]})
    b = model("targets", {"id": [1, 2]})
    result = assert_roles([a, b], [], None, "unknown", "unknown")
    assert result["candidates"][0]["grain_evidence"]["relationships"] == []


def test_known_subject_and_its_explanation_stay_stable_under_all_selection_orders():
    first, lookup, relation = star(rich=True)
    child = model("detail", {"id": [1, 2, 3], "parent": [10, 10, 20], "amount": [3, 6, 9]})
    expected = assert_roles([first, child, lookup], [relation, link(child, first)], first, "subject", "detail", "reference")
    for order in permutations([first, child, lookup]):
        assert recommend_primary_table(order, [link(child, first), relation]) == expected


def test_reversing_tables_keeps_ambiguous_candidates_and_evidence_identical():
    first, lookup, relation = star()
    second = model("inspections", {"id": [7, 8, 9], "parent": [2, 2, 1], "score": [8, 7, 9]})
    other = link(second, lookup)
    expected = assert_roles([first, second, lookup], [relation, other], None, "fact", "fact", "reference")
    assert recommend_primary_table([lookup, second, first], [other, relation]) == expected


def test_missing_row_identity_does_not_turn_an_empty_fact_into_a_lookup():
    small = model("only_empty", {"value": []}, key=())
    large = model("populated", {"id": [1, 2], "measure": [15, 5]})
    assert_roles([small, large], [], None, "unknown", "unknown")


def test_subject_can_use_a_reference_with_multiple_descriptive_fields():
    subject, lookup, relation = star(rich=True)
    lookup.frame["code"] = ["NA", "EU", "AS", "AF"]
    events = model("events", {"id": [7, 8, 9], "parent": [10, 10, 20], "cost": [8, 7, 9]})
    assert_roles([subject, lookup, events], [relation, link(events, subject)], subject, "subject", "reference", "detail")


def test_rich_parent_with_a_measure_only_child_still_requires_a_choice():
    parent = model("cases", {"id": [1, 2], "caption": ["A", "B"], "division": ["East", "West"]})
    child = model("payments", {"id": [7, 8, 9], "parent": [1, 1, 2], "amount": [8, 7, 9]})
    assert_roles([parent, child], [link(child, parent)], None, "unknown", "fact")


def test_repeating_link_to_same_target_outweighs_sample_unique_link_in_role_inference():
    airport = model("airports", {"id": [1, 2, 3], "name": ["A", "B", "C"]})
    flight = model("flights", {"id": [51, 52], "origin": [1, 1], "destination": [2, 3], "fare": [300, 400]})
    result = assert_roles([flight, airport], [link(flight, airport, ("origin",)), link(flight, airport, ("destination",))],
                          flight, "fact", "reference")
    assert {entry["cardinality"] for entry in result["candidates"][0]["grain_evidence"]["relationships"]} == {
        "many_to_one", "one_to_one",
    }


def test_reordered_composite_metadata_can_identify_reference_without_join_evidence():
    parent = model("parent", {"a": [1, 1, 2], "b": [1, 2, 1]}, key=("a", "b"))
    child = model("child", {"id": [10, 20], "amount": [400, 500]})
    result = assert_roles([parent, child], [link(child, parent, ("cb", "ca"), ("b", "a"))], child, "reference", "unknown")
    evidence, = result["candidates"][0]["grain_evidence"]["relationships"]
    assert evidence["remote_fields"] == ["b", "a"]
    assert evidence["state"] == "metadata_only" and not evidence["usable_for_join"]


def test_temporal_attribute_and_measure_support_the_parent_event_grain():
    orders, customers, relation = star()
    orders.frame["ordered_at"] = pd.date_range("2026-01-01", periods=3)
    orders.frame["total_amount"] = [90, 22, 59]
    items = model("items", {"id": [7, 8, 9], "parent": [10, 10, 20], "quantity": [1, 2, 3]})
    assert_roles([orders, items, customers], [relation, link(items, orders)], orders, "subject", "detail", "reference")


def test_measure_only_parent_and_child_keep_competing_event_grains():
    parent, lookup, relation = star()
    parent.frame["total_amount"] = [90, 22, 59]
    parent.frame["tax"] = [9, 2, 5]
    child = model("items", {"id": [7, 8, 9], "parent": [10, 10, 20], "quantity": [1, 2, 3]})
    assert_roles([parent, child, lookup], [relation, link(child, parent)], None, "fact", "fact", "reference")


def test_many_to_one_link_to_third_table_does_not_erase_a_symmetric_pair():
    parent = model("stations", {"id": [1, 2, 3], "name": ["A", "B", "C"]})
    events = model("visits", {"id": [10, 20, 30], "parent": [1, 1, 2]})
    peer = model("profiles", {"id": [11, 12, 13], "parent": [1, 2, 3]})
    assert_roles([parent, peer, events], [link(peer, parent), link(events, parent)], None, "unknown", "unknown", "fact")
