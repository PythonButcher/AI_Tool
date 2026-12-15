**Archived engineering reference.** The picker repair passed all 14 focused tests and the production build. User browser acceptance remains pending.

Goal: Keep the PostgreSQL picker usable when a choice-required response contains malformed candidate evidence.

REPAIR REQUIRED

## User Value

If the service sends an unreadable recommendation, users see a retryable error and keep the model details and data they selected.

## Repair Blocker

**Observed Source**: `parsePrimaryChoice` in `frontend/frontend/src/features/database/DatabaseConnectForm.jsx` admits any truthy object as `grain_evidence`. A candidate with `measure_fields: "amount"` passes that check and throws `TypeError: evidence.measure_fields.join is not a function` in `summarizeEvidence`. Codex reproduced the throw using those functions from the returned source.

**Expected Contract**: The chooser opens only for a valid `POST /api/postgres/workspaces` HTTP 409 with `error.code: "postgres_primary_choice_required"` and valid `primary_recommendation`. A non-null `recommended_table` on `requires_choice`, or malformed evidence consumed by the chooser, must fall back to the existing request error while preserving the draft. Valid choice evidence still opens the chooser. Other failures and saved-model reopen responses use the existing error flow. HTTP 201 still activates even when its recommendation requires choice.

**Regression Test**: `frontend/frontend/src/features/database/DatabaseConnectForm.test.jsx` — `preserves the draft when a choice response contains malformed evidence`; reject an import with a current candidate whose `grain_evidence.measure_fields` is a string. Assert the generic request error renders, the chooser is absent, the name and checked tables and columns remain, and a deliberate retry submits the same automatic request.

**Return Evidence**: Run the focused picker test command and build below. Give the named regression result and the final source lines that validate candidate evidence before it enters chooser state.

## Scope And Target Files

- `frontend/frontend/src/features/database/DatabaseConnectForm.jsx`
- `frontend/frontend/src/features/database/DatabaseConnectForm.test.jsx`

**Required Change Coverage**: all target files

**Maximum Diff Lines**: 250

**Inline Styles**: forbidden

**Async Mutation**: yes

**Preserved Controls**: Keep automatic and manual selection, valid conflict retry, database and column selection, saved-model open and delete, and preview behavior. Test: pass all existing focused picker tests alongside the malformed-evidence regression.

Validate the recommendation discriminator and chooser data before `setChoice`. Check that the renderer receives a valid row count and arrays of strings for measures, dimensions, and dates. Preserve neutral fallback labels for unfamiliar server reason codes. Use the [PostgreSQL contract](../contracts/postgres_workspace.md) and the [active gate](../active_gate/README.md). The [initial handoff](../../archive/phase16_postgres_primary_table_picker_initial_handoff_2026_12_09.md) is a reference for the existing flow.

## Async Mutation Acceptance

**In-Flight Navigation**: Preserve disabled navigation during a pending import. Test: `blocks picker navigation while import is pending` checks Change connection and Preview without saving are disabled until settlement.

**Concurrent Edits**: Keep the submitted projection fixed and invalidate chooser evidence when a later edit changes it. Test: `clears the choice when the table projection changes` confirms the next request contains the edited columns.

**Failure Retry**: Show the existing error and retain the draft after malformed evidence. Test: `preserves the draft when a choice response contains malformed evidence` checks the draft and confirms retry waits for the user.

**Conflict Or Duplicate**: Preserve the valid candidate flow and single-submit guard. Test: `shows candidate reasons and retries the first selected table once` checks the exact manual request and one activation.

**Identity And Unmount**: Keep abort and stale-response handling. Test: `ignores a late import response after unmount` checks the aborted signal and absence of activation.

## Verification And Stop Point

- `npm --prefix frontend/frontend test -- --watchAll=false --runInBand --runTestsByPath src/features/database/DatabaseConnectForm.test.jsx`
- `npm --prefix frontend/frontend run build`
- `git diff --check`

Return the changed files, exact results, and any blocker through the designated Gemini desktop conversation. Stop for Codex integration review. Backend, authorization, status, active gate, and protected Gemini instructions stay outside the frontend change. The user owns browser acceptance.
