# Astra 6.3 assignment — Datastream launch readiness

Make the Hub, Devstream, and Publishing Portal easier to deploy, verify, and recover. Implement and verify the five tasks below when the user starts this assignment in Astra. Use disposable services and synthetic data throughout. Return reviewable changes and evidence for each task.

## Scope and working rules

- Start with [AGENTS.md](../../../../AGENTS.md), the [active gate](../../active_gate/README.md), and [Gemini’s assignment](../../postgres_multi_table_power_query.md). Read the [phase authorization](../../status/phase_authorization.json) for the current phase paths. This launch-readiness batch is a separate assignment with its own review. Keep the gate, status, authorization, and every `GEMINI.md` intact.
- Gemini owns multi-table PostgreSQL Power Query from preview and apply through save, reopen, React, contracts, and tests. Treat the phase’s top-level `allowed_paths` as read-only for this batch. This includes the shared database schema, workspace routes and repositories, saved-dataset and relationship services, Power Query UI, and phase tests. You may run existing tests or reuse stable fixtures without editing them. Put new checks in separate launch-readiness files. If a fix needs a reserved path, report the exact file and observable failing behavior and continue with independent work.
- Record the starting revision and worktree status. Use a separate checkout if available, preserve existing edits, and keep the changes for each task independently reviewable. Use `apply_patch` for source and documentation edits. Keep browser-visible source out of this batch and use HTTP checks and builds for verification. The user owns browser acceptance.
- Work in order where tasks depend on one another. Continue independent work when a task is blocked. Keep services private to the disposable environment, use temporary storage and credentials, and clean up only resources you start. Deployment to a shared or live environment, production credentials, and changes to repository settings are outside this assignment.

## Local compatibility required for all five tasks

- Keep `Launch-Datastream.cmd` working with its current local URLs, test accounts, data paths, and companion app launch behavior. Enable staging configuration and hosted access rules only through the staging entry point. Existing local users must be able to sign in, open saved work, and publish or read private reports with their current permissions and setup.
- Run `python -m pytest -q tests/test_datastream_local.py tests/test_devstream_portal_integration.py` before and after the changes. For shared startup, routing, or auth changes, also run a local-mode HTTP smoke check on separate ports with temporary data. Verify Hub and Devstream access, publisher sign-in, and authorized Portal reads with staging settings absent. Leave the user’s running services and local data alone.
- Return the before and after results. Treat any new local regression as a blocker for the affected change and keep the other tasks moving.

## 1. Boot Datastream in a disposable staging environment

**Deliverable.** Add a runnable staging package for the Hub/Devstream frontend, Devstream API, and Publishing Portal. Serve the built frontends, configure service URLs and storage paths explicitly, and document prerequisites, setup, startup, and shutdown. Reuse the existing application entry points and preserve the Windows launcher. Document where Slipstream and Context Ledger would connect if included in the launch, with any unresolved dependencies.

**Verify.** From a clean checkout containing the proposed changes, build and start the stack with fresh storage and no desktop launcher profile. Show an HTTP success for the Hub and Portal, a successful request routed to the Devstream API, and a readiness check for each required service. Restart against the same staging storage and confirm a persisted fixture is still readable. Run a second startup with required configuration missing and capture the actionable error and nonzero exit result. Return exact commands and the tested service configuration with secrets omitted.

Start with [Windows startup](../../datastream_windows_startup.md), [the Devstream app factory](../../../../backend/app.py), and [the Portal README](../../../../publishing_portal/README.md). Prefer a staging entry point that composes the existing applications without changing Gemini-owned storage code.

## 2. Verify server-side access and tenant isolation

**Deliverable.** Add API integration tests using synthetic publishers and readers in two tenants, including an authorized reader and a reader without a grant in the same tenant. Cover Devstream dataset reads and exports, and Portal report listing, current links, pinned versions, and attachment downloads. Fix confirmed access-control gaps in owned code and add a focused regression for each repair. Where an endpoint has no verified owner or a fix requires a reserved path, record it as a launch blocker with the affected endpoint and the expected access rule. Use existing identity hooks or test fixtures.

**Verify.** Assert that authorized requests return the expected data, readers cannot perform publisher-only writes, and anonymous or unauthorized requests return the contract’s denial without returning protected content. Confirm that a different tenant’s dataset or report is excluded from lists and denied by direct read, export, and attachment endpoints as applicable. Verify that removing a reader grant affects both current and pinned Portal reads. Return the tested endpoint and role matrix, named regressions, and any outstanding gaps.

Start with the [snapshot contract](../../contracts/publishing_portal_table_snapshot.md), [reports contract](../../contracts/publishing_portal_reports.md), [Portal report tests](../../../../tests/test_publishing_portal_reports.py), and [platform integration tests](../../../../tests/test_devstream_portal_integration.py).

## 3. Check Devstream’s core workflow against known answers

**Deliverable.** Add a repeatable test with synthetic input and independently computed expected results. Exercise import, a supported single-table cleaning step, save, reopen, analysis, and export through existing API entry points. Include leading-zero IDs, nulls, dates, and currency. Add a separate read-only relationship aggregation check against direct SQL or fixed expected sums. Reuse an existing PostgreSQL fixture where it fits and keep the relationship check on the current supported analysis path.

**Verify.** Compare reopened rows and schema, row counts after cleaning, grouped join totals, and parsed export values against expected results. Include a join case where duplicate counting would change the answer. Return the fixture, expected totals and how they were computed, and one command that runs the check. Record any contract mismatch with expected and actual values. Keep multi-table Power Query out of this workflow.

Start with the [saved-dataset tests](../../../../tests/test_saved_datasets.py), [Analytics query tests](../../../../tests/test_analytics_query.py), and [relationship execution tests](../../../../tests/test_relationship_execution.py).

## 4. Run a backup and restore drill

**Deliverable.** Inventory durable storage for saved datasets, model metadata and data snapshots, publishing approvals, released reports, attachments, and any identity or configuration dependency required to reopen them. Add a small backup and restore utility or a copy-ready runbook that captures a consistent copy, states required downtime or storage prerequisites, and restores into a fresh destination. Keep credentials and backup payloads out of version control.

**Verify.** Seed a disposable instance with a saved model, a reviewed and released report with an attachment, and a reader grant. Back it up, restore into an empty directory, and start a fresh service instance using only the restored storage and documented configuration. Reopen the saved model, confirm the approval and release are present, and download the original attachment as the granted reader. Compare attachment bytes and confirm an ungranted reader remains denied. Return exact commands and measured restore time for the tested fixture.

Start with the [saved-dataset contract](../../saved_datasets/README.md), [snapshot storage contract](../../contracts/publishing_portal_table_snapshot.md), and [Portal store](../../../../publishing_portal/backend/snapshots.py).

## 5. Create a repeatable release check

**Deliverable.** Add one documented command and a CI job that invokes it. Include focused existing Python tests, the scoped integration checks from this batch, and production builds for the Hub/Devstream and Portal frontends. Add a staging HTTP smoke check that starts only the disposable services it needs and stops them on exit. Use committed dependency manifests and lockfiles. Keep the run independent of desktop-only tooling, live accounts, and provider keys.

**Verify.** Run the release command from a clean checkout containing the proposed changes and report the steps, test counts, build results, and elapsed time. In a disposable run, demonstrate that a deliberately failed check makes the command exit nonzero. Keep the CI implementation wired to that same command. Give a hosted job result only if it actually ran and report any uncovered steps if earlier blockers prevent a full run.

Start with [Devstream frontend scripts](../../../../frontend/frontend/package.json), [Portal scripts](../../../../publishing_portal/package.json), [Python dependencies](../../../../requirements.txt), and [repository verification guidance](../../codex_harness_engineering.md).

## Return to the user

- Report the starting revision and each task’s status as **Complete**, **Partial**, or **Blocked**. For each, list the deliverable paths, exact verification commands and outcomes, and any checks still pending. Include the staged boot and restart result, tenant-access matrix, expected versus observed data totals, restore time, and release-check result.
- Run `git diff --check` and review the full changed-file list against Gemini’s scope and the starting worktree status. Include new files in that review. Summarize any implementation choices that affect how the user runs or reviews the work.
- Stop after returning evidence for these five tasks. The user will review the results before assigning more work.
