Goal: Author, validate, save, and reopen named semantic model revisions from Data Model.

## User Outcome

People can choose a saved dataset in Data Hub, open Semantic Model Builder in Data Model, define its grain, dimensions and metrics, and return to a named version.

## Scope

**Current Step**: Step 1: Implement the dataset-scoped model editor and Data Hub entry

**Target Files**: The five frontend paths listed in the [Gemini handoff](../ai_hand_off/semantic_model_builder.md).

**Step Acceptance**: Start modeling for the selected catalog dataset, validate and save by exact server identity, and reopen a chosen revision without losing surrounding Data Model controls.

**Step Verification**: Run the focused frontend tests, production build, and fixture interaction checks in the handoff.

**Next Step**: Codex reviews source, contract parity and returned verification evidence.

**Continuation Rule**: Gemini implements the bounded handoff and returns via the governed status tracker. Codex reviews the returned evidence at this gate.

**Stop Condition**: Gemini stops on return to Codex. Codex stops for the user browser decision after integration review succeeds.

- [ ] **Step 1: Implement the dataset-scoped model editor and Data Hub entry** — [IN PROGRESS]
- [ ] **Step 2: Review integration and return the browser decision to the user** — [PENDING]

Open the dedicated model editor beside the relationship and Business Objects workflows. The same editor serves the dataset-scoped Data Hub entry. Use the API's supported single-source capability and preserve user edits on recoverable errors.

## Contracts

- [Semantic Model Builder roadmap](../semantic_models/README.md)
- [Dataset-scoped semantic models API](../contracts/semantic_model_builder.md)
- [Gemini frontend assignment](../ai_hand_off/semantic_model_builder.md)

## Acceptance

Prove the Data Hub entry carries the selected catalog ID, validation identifies the relevant draft field, a retry does not create a duplicate, and the editor can reopen two models and select a specific revision after reload. Check loading, empty, unavailable and stale states, both themes, compact and desktop widths, keyboard use, and surrounding Data Model controls.

## Verification

- Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand src/features/data-model/SemanticModelBuilder.test.jsx src/features/database/DataHubWindow.test.jsx src/features/data-model/BusinessObjectsPanel.test.jsx src/App.test.jsx` and `npm --prefix frontend/frontend run build`.
- Run `python .codex/hooks/agent_harness_check.py` and `git diff --check`. Return focused fixture evidence through the handoff's status tracker command.

## Owner And Control Return

Gemini implements through the Antigravity handoff runner and returns to Codex. Codex owns source and integration review. The user owns final browser acceptance.
