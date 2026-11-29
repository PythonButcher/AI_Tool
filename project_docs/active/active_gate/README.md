Goal: Open Analysis first and let people add saved or newly built visuals directly from Dashboard.

## User Outcome

People start in Analysis on a fresh visit and can assemble a dashboard without switching views to add a visual.

## Scope

Set the first-use view and keep saved or explicit navigation intact. Offer saved visual insertion and chart, table, and KPI authoring from Dashboard. Reuse the shared builder, Analytics query, and local collection in `frontend/frontend/src/features/analytics/`.

## Contracts

- [Analytics roadmap](../analytics/README.md#improve-the-existing-analytics-workflow)
- [Analytics query and collection](../contracts/analytics_workspace.md)

## Acceptance

Analysis and Dashboard retain their saved views, drafts, tile layouts, filters, export actions, reset, and explicit tile investigation. A saved visual copies its definition to the active board. A new visual uses the shared builder, and only its current successful query can be added to the board that opened the editor. Cancel leaves the board and Analysis draft intact. Compact dashboards stack tiles and restore the saved grid when widened.

## Verification

- From `frontend/frontend`, run `npm test -- --watchAll=false --runInBand --testTimeout=20000 src/features/analytics src/context/WindowContext.test.jsx src/App.test.jsx src/features/ai/AIShell.test.jsx` and `npm run build`.
- Run `python -m pytest -q tests/test_analytics_query.py` with the repository Python path.
- Exercise the mounted Analytics fixture journey at desktop and compact widths in both themes, including keyboard interaction and reload.
- Run `python .codex/hooks/agent_harness_check.py`, `python C:/Users/18022/.codex/skills/active-gate-governance/scripts/check_active_gate.py project_docs/active/active_gate .`, and `git diff --check`.

## Owner And Control Return

The user owns the browser decision in chat. The [execution status](../status/project_execution_status.md) records ownership and continuation.
