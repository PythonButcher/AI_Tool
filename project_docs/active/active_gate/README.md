Goal: Build the standalone Publishing Portal shell.

## User Outcome

Readers can search the local Library, open a sample report by URL and inspect the same figures in Dashboard, Table and Print.

## Scope

**Target Files**: `publishing_portal/**` and the active gate, status and authorization records.

Limit the reader shell to the searchable Library and one fixture-backed report. The [portal README](../../../publishing_portal/README.md) describes local operation.

## Contracts

Use [Section 1 of the Publishing Portal plan](../future/codex/datastream_publishing_portal_standalone_application_build_plan.md#1-build-the-datastream-themed-portal-shell). Use local fixture rows, one as-of date and shared filters. Mirror the Hub and Devstream theme. App dependencies and assets belong under the portal boundary.

## Acceptance

Verify Library search, empty results, direct and missing routes, report modes, shared totals, keyboard focus, both themes and narrow layouts. Clearly identify preview-only content.

## Verification

Run `npm --prefix publishing_portal run build`, `npm --prefix publishing_portal test`, `python .codex/hooks/ci_harness_check.py`, `python C:/Users/18022/.codex/skills/active-gate-governance/scripts/check_active_gate.py project_docs/active/active_gate .` and `git diff --check`.

## Owner And Control Return

The user owns the Section 1 browser decision in chat. Stop implementation here. Any further section requires its own authorization.
