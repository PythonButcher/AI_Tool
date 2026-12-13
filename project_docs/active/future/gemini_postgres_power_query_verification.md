Goal: Build and run a disposable PostgreSQL integration suite that gives the multi-table Power Query implementation a trustworthy baseline and a direct-SQL reference for relationship totals.

## Why this task matters

Power Query currently accepts a single PostgreSQL snapshot and refuses multi-table workspaces. The next implementation must lift that restriction while preserving model identity, join behavior, and saved revisions. This assignment verifies the behavior that exists today and prepares concrete cases for the upcoming server work. It is independent of the active picker handoff and can run before the new capability contract exists.

## Deliverables

1. Add `tests/primary_table_inference/test_power_query_baseline.py`. Use the existing disposable PostgreSQL and isolated catalog fixtures in that directory. Add a local fixture inside the new module if you need more rows or an extra schema. Keep test setup local to the suite.
2. Write `project_docs/active/reviews/postgres_multi_table_power_query_baseline.md`. Record the commands and actual results, the observed workspace and source boundaries, and the exact assertions Codex should add or change when table-level Refine is implemented.

Read `AGENTS.md`, `project_docs/active/future/postgres_multi_table_power_query.md`, `project_docs/active/saved_datasets/README.md`, and `project_docs/active/contracts/postgres_workspace.md`. Trace the existing routes in `backend/routes/datahub_routes.py` and the preview/apply paths in `backend/services/saved_datasets.py`. Start from `tests/primary_table_inference/conftest.py`, `tests/primary_table_inference/test_query_grain.py`, and the working Refine tests in `tests/test_saved_datasets.py`. Read production code to confirm the public contract. Keep production code, the active gate, authorization, project status, current handoffs, and `GEMINI.md` outside the change.

## Integration cases

- **Single-table preview.** Import one PostgreSQL table via `POST /api/postgres/workspaces`. Call `POST /api/datahub/refine-preview` with a supported filter or rename recipe. Use enough fixture rows to prove that the output count represents the entire snapshot while the returned sample respects its limit. Assert the input snapshot and saved dataset listing are unchanged.
- **Apply and retry.** Apply the previewed recipe through `POST /api/datahub/refine-working`. Assert the returned working copy has the complete transformed rows and a different working identity. Replay the same request ID and payload, then reuse that ID with a different recipe. Prove the exact replay returns the same working copy and that conflicting reuse cannot create another result.
- **Stale workspace.** Advance a working workspace using an existing operation. Submit a stale preparation request and assert the documented conflict and absence of a new copy. Use the current workspace identity rather than constructing a stale response by mocking the route.
- **Multi-table guard without links.** Import `cases`, `case_status`, and `payments`. Show that preview and apply currently refuse this workspace before relationships are configured. Include a request for a non-primary member. Assert the refusal creates no derived snapshots or saved entries. Name these tests as current guard checks so they can be replaced when Codex enables the new path.
- **Multi-table guard with links.** Activate the declared lookup links in the court fixture. Verify the current preparation refusal also preserves the original workspace, primary source, and active relationship state. Compare before and after using the existing public workspace and relationship endpoints.
- **Direct-SQL reference.** Compare the unmodified Datastream execution result to an explicit PostgreSQL `LEFT JOIN` over payments, cases, and statuses. Assert the model primary is `cases`, the execution grain is `payments`, and grouped payment totals include rows with missing case or status keys. State the expected row counts and totals in the review. Compute the expected values independently of Datastream.
- **Save and reopen.** Save the single-table prepared working copy explicitly, reopen from the stored snapshots, and confirm complete transformed rows and parent lineage. Arrange for an unexpected PostgreSQL connection during reopen to fail the test. Keep the original fixture SQL connection available separately for direct-SQL comparisons.

Use small, readable synthetic data. Run against a fresh disposable PostgreSQL 17 instance with `AI_TOOL_DISPOSABLE_PG_PORT` and a temporary SQLite catalog and snapshot root. Use the existing Flask test client so the tests exercise the HTTP handlers. Mock only external effects needed for isolation. Avoid duplicate tests when one case can assert several closely related invariants.

## Review evidence for Codex

Add a short matrix with scenario, current result, intended result, and verification method. Include selecting a non-primary table, identical table names in two schemas, breaking a join key, introducing duplicate keys on the unique side, changed lookup coverage, conflicts during apply, and save/reopen of a prepared model. Distinguish test results you observed from proposed behavior. Give concrete SQL checks for any scenario that could alter row counts or measures. Flag any contract decision that must be made before frontend implementation.

## Verification and return

- Run `python -m pytest -q -ra tests/primary_table_inference/test_power_query_baseline.py` with the disposable cluster enabled. Every new test must execute and pass. Keep skips, xfails, and unimplemented-route mocks out of the suite.
- Run `python -m pytest -q tests/test_saved_datasets.py tests/primary_table_inference/test_query_grain.py` against the same disposable cluster. Run `git diff --check`.
- Return the two file paths, test counts, command results, and the first verification case Codex should carry into the backend implementation. Report the concrete blocker if a check cannot run. Stop after delivering the suite and review.
