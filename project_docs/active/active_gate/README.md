Goal: Keep the PostgreSQL picker usable when the server sends malformed primary-table choice evidence.

## User Outcome

Users can retry a failed model save without losing their selections when the server sends unreadable recommendation evidence.

## Scope

**Current Step**: Step 1: Handle malformed picker choice evidence

**Target Files**: `frontend/frontend/src/features/database/DatabaseConnectForm.jsx` and `frontend/frontend/src/features/database/DatabaseConnectForm.test.jsx`.

**Step Acceptance**: Reject malformed choice data before opening the chooser. Show the safe request error and keep the draft available for retry.

**Step Verification**: Run the focused picker tests and production build in the handoff. Return exact commands, results, and changed files for Codex review.

**Next Step**: Codex reviews the Gemini return against the contract before the user decides browser acceptance.

**Continuation Rule**: The user starts the bounded handoff in their designated Gemini desktop conversation and relays the return to Codex.

**Stop Condition**: Gemini returns the implementation and verification evidence for Codex review.

- [ ] **Step 1: Handle malformed picker choice evidence** — [IN PROGRESS]

## Contracts

Use the [bounded Gemini handoff](../ai_hand_off/postgres_primary_table_picker.md), [PostgreSQL workspace contract](../contracts/postgres_workspace.md), and [frontend ownership rules](../rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md). The import endpoint accepts `primary_mode` and owns the recommendation evidence and selected table identity.

## Acceptance

The focused regression sends a choice-required response with the wrong evidence type and verifies the picker remains usable. Valid automatic, manual, and choice retry scenarios still pass.

## Verification

Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand --runTestsByPath src/features/database/DatabaseConnectForm.test.jsx`, `npm --prefix frontend/frontend run build`, and `git diff --check`. Codex runs the repository documentation checks at review.

## Owner And Control Return

Gemini owns the bounded frontend implementation in the user-designated desktop conversation. Return evidence to Codex. The user owns final browser acceptance in chat.
