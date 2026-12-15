"""Shared HTTP helpers and state snapshots for Power Query PostgreSQL baseline tests."""

from .test_postgres_import import import_model, table


LEDGER_RECIPE = [
    {"type": "rename_columns", "params": {"mappings": {"amount": "net_amount"}}},
    {
        "type": "filter_rows",
        "params": {"conditions": [{"column": "entry_id", "operator": "gte", "value": "16"}]},
    },
]


def import_ledger(client, pg_settings, name="Ledger Snapshot"):
    response = import_model(client, pg_settings, [table("baseline", "ledger_entries")], name=name)
    assert response.status_code == 201, response.json
    return response.json


def import_court(client, pg_settings, name="Court Workspace"):
    selection = [table("court", item) for item in ("case_status", "payments", "cases")]
    response = import_model(client, pg_settings, selection, primary=selection[0], name=name)
    assert response.status_code == 201, response.json
    return response.json


def snapshot_files(tmp_path):
    root = tmp_path / "snapshots"
    if not root.exists():
        return {}
    return {path.name: path.read_bytes() for path in sorted(root.iterdir())}


def source_by_name(envelope, qualified_name):
    return next(source for source in envelope["sources"] if source["name"] == qualified_name)


def refine_preview(client, workspace, source_id, steps, *, version=None):
    return client.post(
        "/api/datahub/refine-preview",
        json={
            "workspace_id": workspace["workspace_id"],
            "workspace_version": workspace["version"] if version is None else version,
            "source_id": source_id,
            "steps": steps,
        },
    )


def refine_working(
    client,
    workspace,
    source_id,
    steps,
    request_id,
    *,
    version=None,
    source_fingerprint=None,
):
    payload = {
        "workspace_id": workspace["workspace_id"],
        "workspace_version": workspace["version"] if version is None else version,
        "source_id": source_id,
        "steps": steps,
        "request_id": request_id,
    }
    if source_fingerprint is not None:
        payload["source_fingerprint"] = source_fingerprint
    return client.post("/api/datahub/refine-working", json=payload)


def activate_declared_links(client, imported):
    base = f"/api/data-workspaces/{imported['workspace']['workspace_id']}"
    candidates_res = client.post(f"{base}/relationship-candidates")
    assert candidates_res.status_code == 200, candidates_res.json
    candidates = candidates_res.json["candidates"]
    assert len(candidates) == 2
    activated = []
    for candidate in candidates:
        created = client.post(
            f"{base}/relationships",
            json={**candidate, "is_active": True, "is_confirmed": True},
        )
        assert created.status_code == 201, created.json
        rel = created.json["relationship"]
        assert rel["is_active"] is True and rel["is_confirmed"] is True
        activated.append(rel)
    return activated


def capture_public_state(client, tmp_path, workspace_id, primary_source_id=None):
    state = {
        "workspace": client.get(f"/api/data-workspaces/{workspace_id}").json["workspace"],
        "relationships": client.get(f"/api/data-workspaces/{workspace_id}/relationships").json[
            "relationships"
        ],
        "sources": client.get("/api/data-sources").json["sources"],
        "datasets": client.get("/api/datahub/datasets").json["datasets"],
        "snapshots": snapshot_files(tmp_path),
    }
    if primary_source_id is not None:
        state["primary_source"] = client.get(f"/api/data-sources/{primary_source_id}").json[
            "source"
        ]
    return state
