Goal: Make Power Query usable for a selected table in a multi-table PostgreSQL model, from preview through apply, save, and reopen.

## User Outcome

Users can prepare any eligible imported table in Power Query and keep the full model and its relationships when they apply the recipe.

## Scope

**Current Step**: Step 1: Deliver and verify multi-table PostgreSQL Power Query

**Target Files**: PostgreSQL import and saved-data Refine services, model persistence, the Devstream Power Query entry points and editor, relevant contracts, and focused tests. See the full-stack assignment for the starting files.

**Step Acceptance**: Select, preview, and apply a recipe to a non-primary table in Devstream. Save and reopen the full prepared model and prove relationship totals against SQL. Keep the current one-table workflow passing.

**Step Verification**: Run the disposable PostgreSQL and SQLite tests, focused React tests, production build, and synthetic end-to-end flow in the full-stack assignment.

**Next Step**: Codex reviews the complete Gemini return before user browser acceptance.

**Continuation Rule**: The user starts Gemini in the designated desktop chat. Gemini owns both backend and frontend implementation and carries the work through all milestones in the assignment.

**Stop Condition**: Gemini returns the integrated feature and verification evidence, or identifies a concrete blocker that prevents further implementation.

- [ ] **Step 1: Deliver and verify multi-table PostgreSQL Power Query** — [IN PROGRESS]

## Contracts

Use the [Gemini full-stack assignment](../postgres_multi_table_power_query.md), [PostgreSQL workspace contract](../contracts/postgres_workspace.md), and [saved dataset contract](../saved_datasets/README.md). Gemini defines and verifies the table-level preview and apply contract before wiring React.

## Acceptance

Connect `cases`, `case_status`, and `payments`. Prepare `payments` in Power Query, apply, save, and reopen. The prepared model retains all three tables, `cases` remains primary, and payment totals match SQL. Attempting to drop a join key identifies the affected relationship and leaves the existing model usable.

## Verification

Run the disposable PostgreSQL suites and focused React tests listed in the assignment, `npm --prefix frontend/frontend run build`, `python .codex/hooks/agent_harness_check.py --phase-diff`, and `git diff --check`.

## Owner And Control Return

The user launches the designated Gemini desktop chat. Gemini owns delivery across server, persistence and React. Codex reviews the returned implementation. The user owns final browser acceptance.
