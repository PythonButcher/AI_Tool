Goal: Let a Devstream user delete one saved PostgreSQL model from the database connection panel.

## User Outcome

Each saved model row has a Delete action that asks for confirmation. After deletion, the selected model disappears and cannot be reopened through the picker. The active workspace, PostgreSQL tables and separately saved Data Hub datasets remain available.

## Scope

Limit deletion to the saved PostgreSQL entry addressed by workspace ID. Keep the working workspace and the underlying data available to analyses and Data Hub datasets.

## Contracts

Use the [PostgreSQL workspace contract](../contracts/postgres_workspace.md).

## Acceptance

Confirm one row's deletion, then reopen the connection panel. The selected row stays absent and the other entries can still open. Preview without saving and Import remain available.

## Verification

Run `python -m pytest -q tests/test_postgres_workspace.py`, `npm --prefix frontend/frontend test -- --watchAll=false --runInBand DatabaseConnectForm.test.jsx`, `npm --prefix frontend/frontend run build`, the repository harness, active-gate validation and `git diff --check`.

## Owner And Control Return

The user owns final browser acceptance in chat.
