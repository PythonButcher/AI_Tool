# Project Execution Status

## Current Gate: Open local Slipstream from the Datastream hub

- **Current Gate**: Open local Slipstream from the Datastream hub
- **Roadmap Phase**: Phase 0
- **Phase State**: `AWAITING USER ACCEPTANCE`
- **What This State Means**: The same-device launch and manual ledger workflow passed engineering verification.
- **Current Milestone**: Local launch and ledger verification
- **Automatic Continuation**: `WAIT_FOR_USER`
- **Current Owner**: User
- **Backend Readiness**: `complete`
- **Frontend Readiness**: `not_applicable`
- **Next Action**: Return the browser decision in chat.
- **Required Action**: User acceptance of the local Slipstream launch.
- **Active Gate**: `project_docs/active/active_gate/README.md`
- **Authorization Record**: `project_docs/active/status/phase_authorization.json`
- **Roadmap**: `project_docs/active/future/codex/three_project_data_platform_review.md`
- **Active Handoff**: None.
- **Latest Verification**: The production build passed with existing warnings. In the browser, the hub opened a separate Slipstream tab. Devstream imported the built-in ledger CSV and summed six rows to $48,920.50, matching Slipstream's printed control total. Credit CR-9061 traced back to page 2 in Slipstream.

## Paused Semantic Model Builder Review

Codex still owns the returned frontend review. The [review checkpoint](../semantic_models/frontend_review_checkpoint.md) preserves the assignment, contract, and verification instructions. Gemini reported 40 focused tests and a clean build. The API gate passed 96 focused tests and four NLP chart regressions.

## Pending Analysis and Dashboard Acceptance

The user owns the browser decision for first-use Analysis navigation and adding saved or newly built visuals directly from Dashboard. Engineering verification passed 81 focused frontend tests, 40 Analytics query tests, scoped ESLint, and the production build. Chrome with fixture data verified both themes at 1440 and 390 pixels, including restoration of the stored desktop layout after resizing. See the [Analytics roadmap](../analytics/README.md).

The user accepted [Reset Analytics](../../archive/analytics_reset_accepted_2026_11_28.md) and [Check keys](../../archive/data_model_key_checks_accepted_2026_11_28.md) on November 28, 2026.

## Paused Business Object Work

The saved-definition reopen repair passed 115 focused backend tests. The local Data Hub API recovered the original definition and returned the same workspace and revision twice while preserving the other named dataset. The user still owns the browser decision for that repair.

The [record-to-Analytics checkpoint](../../archive/business_object_record_analytics_checkpoint_2026_11_27.md) preserves the exact server scope step. The [record browser engineering review](../../archive/business_object_record_browser_reviewed_2026_11_26.md) records passing tests and layout evidence. Final Business Objects browser acceptance remains pending.

## Pending Data Tools Acceptance

The Data Tools tab, Workspace landing, and initial Power Query preview remain awaiting the user's browser decision. The repair passed 97 focused frontend tests, 48 backend regression tests, seven App tests after the phone-width pane fix, Chrome fixtures at 1440 and 390 pixels, and the production build with existing warnings.

The inline Data Tools workbench also awaits the user's browser decision. It passed 101 focused frontend tests, 48 backend regression tests, and the production build with existing warnings. Chrome fixtures at 1440 and 390 pixels verified inline API and SQL, upload, quality tools, preview filters, Refine, explicit save, and reopening after reload. See the [UI workflow inventory](../reviews/devstream_ui_workflow_inventory.md).

## Pending Analytics Workbench Acceptance

The customizable Analysis workbench remains **awaiting user acceptance** in chat. The user owns the browser decision. Engineering verification passed 34 focused Analytics and WindowContext tests, scoped ESLint, and the production build. Chrome with fixture data verified pointer and keyboard snapping, visible resize handles and placement preview, per-panel locks, chart and draft preservation, compact stacking, reload, reset, and print layout. See the [Analytics roadmap](../analytics/README.md) and the preserved authorization in [phase_authorization.json](phase_authorization.json).

The user reported that the CSV analysis using Sum of sales worked in the browser. This verifies the reported raw-field aggregation path. Governed metric and Business Object validation remain separate.

Gemini's [field-assignment redesign return](../../archive/analytics_field_assignment_redesign_return_2026_11_27.md) remains available for browser review.

## Pending PostgreSQL Workspace Acceptance

PostgreSQL imports and saved-model reopening are available from Devstream's Connect database workflow. [The PostgreSQL contract](../contracts/postgres_workspace.md) describes discovery, snapshots, and saved models. Local branch integration passed 53 focused backend tests with a disposable PostgreSQL 17 instance, 82 focused frontend tests, and the production build with warnings. The user owns browser acceptance.

## Preserved Interface Verification

AI Chat retains its conversation controls, optional navigation rail, composer, model modes, and BI results. The authorization record holds the verification evidence for model routing, conversation management, and dock behavior. ML Studio's home and learning experience remains awaiting user acceptance.

## Preserved ML Studio State

ML Studio bulk preparation and full editor remain engineering-complete and **awaiting user acceptance**, without browser acceptance. The 2026-10-08 evidence remains: 96 frontend tests, 65 focused backend tests, changed Python compilation, frontend production build, CI harness, 28 hook tests, 7 policy tests and whitespace checks passed. Build warnings were pre-existing; Jest/hook fixtures needed execution outside the restricted sandbox. Shared theme tokens apply to ML Studio; its workflow behavior is unchanged.

The [ML Studio contract](../contracts/ml_studio.md) retains capability limitations. Managed uploads remain intact and ignored. The [configuration proposal](../future/codex/codex_configuration_redesign.md) remains deferred. Python tests use `PYTHONPATH=.codex_tmp_py;.codex_tmp_py/site-packages`.

## Completion Rule

The user owns the final browser decision in chat.
