"""Pin key and relationship evidence independently of the recommendation."""

import pandas as pd
import pytest

from backend.services.primary_table_inference import ModelLink, ModelTable, recommend_primary_table


@pytest.mark.parametrize(("values", "state", "missing", "distinct"), [
    pytest.param([1, 2, 3], "verified", 0, 3, id="complete-integer-key"),
    pytest.param(["001", "01", "1"], "verified", 0, 3, id="exact-text-identity"),
    pytest.param([1, 1, 2], "repeated", 0, 2, id="duplicate-identity"),
    pytest.param([1, None, 2], "incomplete", 1, 2, id="partial-null-key"),
    pytest.param([None, None], "incomplete", 2, 0, id="all-null-key"),
    pytest.param([], "empty", 0, 0, id="empty-key-is-unproven"),
])
def test_primary_key_observations(values, state, missing, distinct):
    frame = pd.DataFrame({"id": values})
    result = recommend_primary_table([ModelTable(("s", "entries"), frame, ("id",))])
    assert result["candidates"][0]["grain_evidence"]["keys"] == [{
        "fields": ["id"], "kind": "primary_key", "state": state,
        "missing_rows": missing, "distinct_keys": distinct,
    }]


def test_unprojected_primary_key_has_no_observed_uniqueness():
    model = ModelTable(("s", "entries"), pd.DataFrame({"label": ["x", "y"]}), ("id",))
    key = recommend_primary_table([model])["candidates"][0]["grain_evidence"]["keys"][0]
    assert (key["state"], key["missing_rows"], key["distinct_keys"]) == ("unprojected", None, None)


def test_declared_unique_alternate_key_is_verified():
    model = ModelTable(("s", "entries"), pd.DataFrame({"barcode": ["x", "y"]}), unique_keys=(("barcode",),))
    key = recommend_primary_table([model])["candidates"][0]["grain_evidence"]["keys"][0]
    assert (key["kind"], key["state"]) == ("unique_constraint", "verified")


@pytest.mark.parametrize(("first", "second", "state", "distinct"), [
    pytest.param([1, 1, 2], [1, 2, 1], "verified", 3, id="composite-tuple-uniqueness"),
    pytest.param([1, 1, 2], [1, 1, 2], "repeated", 2, id="composite-duplicate-pair"),
    pytest.param([1, None, 2], [1, 2, 2], "incomplete", 2, id="composite-null-component"),
])
def test_composite_identity(first, second, state, distinct):
    model = ModelTable(("s", "entries"), pd.DataFrame({"a": first, "b": second}), ("b", "a"))
    key = recommend_primary_table([model])["candidates"][0]["grain_evidence"]["keys"][0]
    assert (key["fields"], key["state"], key["distinct_keys"]) == (["b", "a"], state, distinct)


@pytest.mark.parametrize(("left", "right", "declared", "state", "cardinality", "matches"), [
    pytest.param([1, 1, 2], [1, 2], True, "verified", "many_to_one", 2, id="repeating-foreign-key"),
    pytest.param([1, 2], [1, 2], True, "verified", "one_to_one", 2, id="symmetric-declared-link"),
    pytest.param([1, 1, 9], [1, 2], True, "weak", None, 1, id="declared-link-with-unmatched-key"),
    pytest.param([1, 1], [1, 1], True, "weak", None, 1, id="duplicate-target-must-not-fan-out"),
    pytest.param([1, 1, 2], [1, 2, None], True, "weak", None, 2, id="incomplete-target-key"),
    pytest.param(["1", "1", "2"], [1, 2], True, "incompatible_types", None, None, id="no-string-number-coercion"),
    pytest.param([1, 1], [1, 2], False, "weak", None, 1, id="one-coincidental-observed-match"),
    pytest.param([1, 1, 2, None, None, None, None], [1, 2], False, "weak", None, 2, id="mostly-null-inferred-link"),
    pytest.param([8, 8, 9], [1, 2], False, "weak", None, 0, id="observed-name-without-value-overlap"),
])
def test_join_evidence(left, right, declared, state, cardinality, matches):
    source = ModelTable(("s", "events"), pd.DataFrame({"state_id": left}))
    target = ModelTable(("s", "states"), pd.DataFrame({"id": right}), ("id",))
    links = [ModelLink(source.identity, target.identity, ("state_id",), ("id",))] if declared else []
    result = recommend_primary_table([source, target], links)
    relation, = result["candidates"][0]["grain_evidence"]["relationships"]
    assert (relation["state"], relation["cardinality"], relation.get("matched_distinct_keys")) == (state, cardinality, matches)
    assert relation["usable_for_join"] is (state == "verified")
