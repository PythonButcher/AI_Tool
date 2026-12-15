# Project Execution Status

## Current Gate: Multi-table PostgreSQL Power Query

- **Current Gate**: Multi-table PostgreSQL Power Query
- **Roadmap Phase**: Phase 17
- **Phase State**: `IN PROGRESS`
- **What This State Means**: Gemini has user authorization for the complete backend and frontend feature in the designated desktop chat.
- **Current Milestone**: Step 1: Deliver and verify multi-table PostgreSQL Power Query
- **Automatic Continuation**: `WAIT_FOR_USER`
- **Current Owner**: User
- **Backend Readiness**: `implementation_required`
- **Frontend Readiness**: `blocked_contract_and_api_first`
- **Required Action**: The user opens the full-stack assignment in Gemini. Gemini implements preview, apply, persistence, and React and returns the working feature to Codex for review.
- **Active Gate**: `project_docs/active/active_gate/README.md`
- **Authorization Record**: `project_docs/active/status/phase_authorization.json`
- **Roadmap**: `project_docs/active/postgres_multi_table_power_query.md`
- **Active Handoff**: None. The full-stack Gemini assignment is the roadmap linked above.
- **Latest Verification**: The [disposable PostgreSQL baseline](../reviews/postgres_multi_table_power_query_baseline.md) reproduces the multi-table Refine restriction and establishes SQL reference totals for the court model.

## PostgreSQL Relationship Engine

The backend primary-table recommendation and relationship execution work is **complete**. All 89 recommendation tests and 51 focused regressions passed on disposable PostgreSQL 17. The court fixture verified that `cases` can be the model primary while payment analyses use payment rows and match direct SQL totals. The picker repair passed 14 focused frontend tests and the production build. Its [browser acceptance](../../archive/phase16_postgres_primary_table_picker_repair_awaiting_browser.md) remains with the user.

## Pending Saved PostgreSQL Model Deletion Acceptance

The saved-model Delete action awaits the user's browser decision. Verification covered 24 backend tests against disposable PostgreSQL 17, four React tests, 31 hook tests, SQLite migration, Python compilation, and the Devstream build. The [PostgreSQL contract](../contracts/postgres_workspace.md) defines the deletion behavior.

## Paused Devstream Report Publishing

Publishing Portal Phase 2 was paused at Step 1, connecting the Devstream publisher workflow. The [paused Gemini handoff](../future/devstream_report_publishing_handoff.md) retains the assignment and the [roadmap](../future/codex/publishing_portal_reports_rebuild.md) retains the broader scope. The producer, Portal and launcher passed 37 focused tests.

## Publishing Portal Engineering Verification

The [Reports contract](../contracts/publishing_portal_reports.md) specifies intake through POST /api/publishing/v1/reports/review and /api/publishing/v1/reports/releases, plus authorized listing, version reads and attachments. The test fixture generator and disposable launch live in `tests/run_datastream_platform_browser.py`. Run the usual local [Windows startup launcher](../datastream_windows_startup.md) or use the [standalone Portal launch instructions](../../../publishing_portal/README.md). The user owns browser acceptance.

## Pending Windows Startup Acceptance

The user owns the decision on [one-click startup](../datastream_windows_startup.md). Twenty-seven focused Python tests passed, including local account reuse and simulated dependency setup. A Windows Chrome run passed with disposable data. The user's existing services stayed running.

## Pending Hub and Reader Workspace Acceptance

The user owns browser acceptance for the Hub, role routing, private publishing and the Reader Workspace. On December 4, 23 React app tests and 20 publishing backend tests passed. The December 3 Chrome check covered landing, sign-in, publishing from Devstream and Slipstream, Portal reading, and shared sign-out.

The signed-out Hub has a polished landing with an optional dark-mode snow effect. The reader Hub opens Slipstream and Publishing Portal and provides Working Notes, a Follow-Up Tracker, and a customizable tool dock. Notes, follow-ups, and dock settings use account-keyed storage in the local browser profile.

See [next-work options](../future/next_work_options.md) for candidate follow-ups.

## Pending Slipstream Acceptance

The user still owns the browser decision for the local same-tab launch from the Hub and return from Slipstream. Engineering verified launch, Back and the Datastream return link in one tab. The manual ledger pilot matched the printed $48,920.50 control total from six imported rows and traced credit CR-9061 to page 2. The [authorization record](phase_authorization.json) retains the Slipstream scope, approval and gate revision.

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

## Pending PostgreSQL Import and Reopen Acceptance

PostgreSQL imports and saved-model reopening are available from Devstream's Connect database workflow. [The PostgreSQL contract](../contracts/postgres_workspace.md) describes discovery, snapshots, and saved models. Local branch integration passed 53 focused backend tests with a disposable PostgreSQL 17 instance, 82 focused frontend tests, and the production build with warnings. The user owns browser acceptance.

## Preserved Interface Verification

AI Chat retains its conversation controls, optional navigation rail, composer, model modes, and BI results. The authorization record holds the verification evidence for model routing, conversation management, and dock behavior. ML Studio's home and learning experience remains awaiting user acceptance.

## Preserved ML Studio State

ML Studio bulk preparation and full editor remain engineering-complete and **awaiting user acceptance**, without browser acceptance. The 2026-10-08 evidence remains: 96 frontend tests, 65 focused backend tests, changed Python compilation, frontend production build, CI harness, 28 hook tests, 7 policy tests and whitespace checks passed. Build warnings were pre-existing; Jest/hook fixtures needed execution outside the restricted sandbox. Shared theme tokens apply to ML Studio; its workflow behavior is unchanged.

The [ML Studio contract](../contracts/ml_studio.md) retains capability limitations. Managed uploads remain intact and ignored. The [configuration proposal](../future/codex/codex_configuration_redesign.md) remains deferred. Python tests use `PYTHONPATH=.codex_tmp_py;.codex_tmp_py/site-packages`.

## Completion Rule

The user owns final browser decisions in chat.
