Goal: Keep saved Business Object definitions available when users reopen their named dataset.

## User Outcome

A user can save a definition, rearrange the Data Model canvas, and still see the same definition after reopening their named dataset in Data Hub.

## Scope

Keep the workspace and definition IDs across canvas position edits. Reuse the saved model configuration for Analytics, and recover a detached definition when the saved revision and model identify its original workspace.

## Contracts

- [Business Objects roadmap](../business_objects/README.md#delivery-order)
- [Saved dataset open contract](../saved_datasets/README.md#opening-and-inspecting)

## Acceptance

Definitions and their workspace identities survive repeated reopens after layout edits. A genuinely changed model still reopens its saved configuration. Recovery uses evidence that identifies the exact saved revision and compatible workspace.

## Verification

- `python -m pytest -q tests/test_saved_datasets.py tests/test_business_objects.py tests/test_source_workspace_context.py tests/test_source_relationships.py tests/test_analytics_query.py tests/test_relationship_execution.py`
- `python -m py_compile backend/services/saved_datasets.py backend/repositories/saved_dataset_repository.py`
- `python .codex/hooks/ci_harness_check.py`
- `git diff --check`

## Owner And Control Return

The user owns the browser decision in chat. The [execution status](../status/project_execution_status.md) records ownership and continuation.
