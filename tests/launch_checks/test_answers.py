"""Compare the HTTP workflow to a fixed ledger and a separate join."""

import csv
from decimal import Decimal
from io import StringIO

from .support import Client, DATA, save_model, tenant_api


LEDGER = b"""account,booked,amount,memo
00007,2026-02-01,$12.50,first
00008,2026-02-02,$0.00,void
A15,2026-02-03,$8.75,
00007,2026-02-04,$2.25,last
"""
EXPECTED = [
    {"account": "00007", "booked": "2026-02-01", "amount": 12.50, "memo": "first"},
    {"account": "A15", "booked": "2026-02-03", "amount": 8.75, "memo": None},
    {"account": "00007", "booked": "2026-02-04", "amount": 2.25, "memo": "last"},
]


def totals(dev, opened, dimension, field):
    result = dev.call("POST", "/api/analytics/query", json={
        "source": {"kind": "workspace", "analysis_context": opened["analysis_context"]},
        "query": {"group_by": [{"field": dimension}],
                  "measures": [{"id": "total", "field": field, "aggregation": "sum"}]},
    }).json()
    assert result["row_count"] == opened["row_count"]
    assert not result["truncated"] and len(result["rows"]) == 2
    return {row[dimension]: row["total"] for row in result["rows"]}, result["summary"]["total"]


def test_clean_save_reopen_analyze_and_export(tmp_path):
    with tenant_api(tmp_path) as (url, accounts), Client(url, accounts, "dev") as dev:
        uploaded = dev.upload("ledger.csv", LEDGER)
        assert len(uploaded["full_data"]) == 4
        ws = uploaded["workspace"]
        edit = dev.call("POST", DATA + "/refine-working", json={
            "workspace_id": ws["workspace_id"], "workspace_version": ws["version"],
            "source_id": ws["primary_source_id"], "request_id": "positive-only",
            "steps": [{"type": "filter_rows", "params": {"conditions": [
                {"column": "amount", "operator": "gt", "value": "0"},
            ]}}],
        }).json()
        assert edit["row_count"] == 3 and edit["full_data"] == EXPECTED
        saved = dev.save(edit["workspace"], "Posted payments")
        assert saved["kind"] == "refined" and saved["row_count"] == 3
        # Change the legacy active data before reopening and exporting by identity.
        dev.upload("other.csv", b"id,amount\n42,999\n")
        dev.call("POST", "/api/bypass_cleaning", json={})
        opened = dev.reopen(saved["dataset_id"])
        assert opened["row_count"] == 3 and opened["full_data"] == EXPECTED
        assert opened["schema"] == [
            {"name": name, "position": i, "data_type": kind, "nullable": name == "memo"}
            for i, (name, kind) in enumerate([
                ("account", "object"), ("booked", "object"), ("amount", "Float64"), ("memo", "object"),
            ])
        ]
        assert totals(dev, opened, "account", "amount") == ({"00007": 14.75, "A15": 8.75}, 23.50)
        export = dev.call("GET", "/api/export", params={"dataset_id": saved["dataset_id"], "format": "csv"})
        parsed = csv.DictReader(StringIO(export.content.decode("utf-8")))
        assert parsed.fieldnames == list(EXPECTED[0])
        assert [{**row, "amount": Decimal(row["amount"]), "memo": row["memo"] or None}
                for row in parsed] == EXPECTED


def test_relationship_aggregation_counts_each_order_once(tmp_path):
    with tenant_api(tmp_path) as (url, accounts), Client(url, accounts, "dev") as dev:
        opened = dev.reopen(save_model(dev))
        assert opened["row_count"] == 4
        assert len(opened["analysis_context"]["relationship_ids"]) == 1
        # Two equal payments belong to customer 1. Customer 3 adds 300 to East.
        assert totals(dev, opened, "customers.region", "orders.cents") == ({"East": 2800, "West": 875}, 3675)
