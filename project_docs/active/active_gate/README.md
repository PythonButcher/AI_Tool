Goal: Prepare a bounded frontend handoff so PostgreSQL picker users can review a primary-table recommendation and resolve ambiguous models.

## User Outcome

Users can leave the primary selection automatic or deliberately choose any selected table. When the model has competing grains, the picker can present the candidates and let users retry with their decision.

## Scope

**Current Step**: Step 1: Prepare the PostgreSQL picker handoff

**Target Files**: Read `frontend/frontend/src/features/database/DatabaseConnectForm.jsx` and `DatabaseConnectForm.test.jsx`. Prepare one bounded handoff under `project_docs/active/ai_hand_off/`.

**Step Acceptance**: Specify how the picker handles automatic intent, an explicit first-table choice, and a choice-required response while retaining the form selections.

**Step Verification**: Check the evidence against the picker source, the PostgreSQL contract, and the import suite. Run the repository documentation checks.

**Next Step**: Route the handoff through the user-designated frontend workflow.

**Continuation Rule**: The lead Codex chat prepares and verifies the handoff and records the frontend owner before transferring control.

**Stop Condition**: Return the verified handoff path to the user.

- [ ] **Step 1: Prepare the PostgreSQL picker handoff** — [IN PROGRESS]

## Contracts

Use the [PostgreSQL workspace contract](../contracts/postgres_workspace.md) and [frontend ownership rules](../rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md). The import endpoint accepts `primary_mode` and owns the recommendation evidence and selected table identity.

## Acceptance

The handoff covers automatic import in `saveModel` with `primary_mode: "auto"` and `primary` omitted, the `postgres_primary_choice_required` response, and explicit retry with the selected qualified identity in manual mode. Its test requirements cover the prefilled status case, competing fact candidates, rejection followed by retry, and choosing the first selected table deliberately.

## Verification

Run `python .codex/hooks/ci_harness_check.py`, `python C:/Users/18022/.codex/skills/active-gate-governance/scripts/check_active_gate.py project_docs/active/active_gate .`, and `git diff --check`.

## Owner And Control Return

The lead Codex chat owns handoff preparation. The user starts the designated frontend workflow and owns final browser acceptance in chat.
