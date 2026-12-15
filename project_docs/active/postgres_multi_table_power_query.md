Goal: Make Power Query work end to end in Devstream when a user connects more than one PostgreSQL table.

## Assignment for Gemini

The user authorizes Gemini to implement this entire feature, including backend routes and services, model persistence, React, API contracts, and tests. Work in the designated Gemini desktop chat. Implement and verify all three milestones below in order in the same assignment. Move from backend to UI as soon as your route and persistence tests pass. The deliverable is a working feature users can open and use in Devstream.

## User outcome

After importing several PostgreSQL tables, users can open Power Query and choose the table to prepare. They can preview and apply steps without exporting a file or reimporting the table into a separate workspace. Applying the recipe opens a new working copy of the full model with the prepared table in place. The user can then save and reopen that model through Data Hub.

## Current behavior and scope

Start with `AGENTS.md`, the [active gate](active_gate/README.md), the [saved dataset contract](saved_datasets/README.md#api-contract), and the [PostgreSQL contract](contracts/postgres_workspace.md). The [returned baseline](reviews/postgres_multi_table_power_query_baseline.md) explains the current refusals and supplies disposable fixtures and expected SQL results. Carry the relevant assertions into the implementation. Multi-table preview needs to resolve a selected member independently of the workspace primary. Apply needs to preserve the model that contains that member. [App eligibility](../../frontend/frontend/src/App.jsx#L124) · [Refine service](../../backend/services/saved_datasets.py#L187)

Start server edits in `backend/services/saved_datasets.py`, `backend/services/postgres_workspace.py`, and `backend/services/workspace_context.py`. Inspect the existing saved model and workspace repositories for atomic registration and model restoration. Start UI edits in `frontend/frontend/src/App.jsx`, `frontend/frontend/src/components/data_management/DataCleaningForm.jsx`, and `frontend/frontend/src/features/data-tools/DataToolsWorkbench.jsx`. Extend adjacent helpers, contracts and tests where necessary for this feature. Preserve the returned baseline files and adapt outdated refusal assertions as the corresponding behavior changes. Leave every `GEMINI.md` untouched.

Support one explicitly selected table per recipe in a multi-table PostgreSQL snapshot workspace, including primary and lookup tables and saved models reopened in Devstream. Use the selected snapshot's rows and schema. Keep the model primary and analysis grain governed by existing model rules. Joined views as Power Query inputs, cross-table transformations, and writing changes back to PostgreSQL are outside this delivery.

## Implementation order

### 1. Build and verify table-level preview

- Extend the server capability contract to identify eligible workspace members and why a source is unavailable. Expose it on PostgreSQL import, PostgreSQL reopen, and Data Hub model activation so every entry point provides the same answer.
- Resolve the requested source against the submitted workspace and version. Preview the recipe against the full stored snapshot and return its qualified identity, a bounded row sample, output schema and row count, source fingerprint, governance results, and the impact on model dependencies. Reuse the existing recipe engine and source resolution. Reject an out-of-workspace source or stale version and leave the workspace intact.
- Let the editor load a freshly selected table with an empty recipe, either through an additive preview request or a dedicated read endpoint. Apply still requires a recipe. Document the actual request, responses, errors, and identity fields before consuming them in React.
- Verify the route against disposable PostgreSQL imports with and without configured relationships. Cover a non-primary table, two tables with the same local name in different schemas, stale input, and the existing single-source route.

### 2. Build apply, save, and reopen for the full model

- Apply to a new working copy of the whole model. Reuse unchanged source snapshots. Replace the selected member with the prepared snapshot and preserve aliases, layout, the primary role, and the configured analysis scope. Remap relationship endpoints and dependent object IDs to the new working copy and record the input snapshot, recipe, and derived source in lineage.
- Check dependencies against the actual transformed schema and rows before publishing. Revalidate affected links with the existing key, cardinality, and execution rules. Report changed key coverage when a valid transformation alters matches. Block Apply with named dependencies if a recipe breaks a configured join key, violates required cardinality, or leaves a saved metric or Business Object with unresolved fields. Keep the original model and active links available if the operation fails.
- Commit the derived source, workspace, relationship and object mappings, and retry receipt atomically. A retry with the same request ID and payload resolves to the same working copy. Recheck the workspace version and snapshot fingerprint during apply. Save Dataset should create or update a named model only on explicit save, with enough lineage and model state to reopen the prepared table and execute its relationships.
- Return the new working model plus the prepared member's new source ID or an explicit old-to-new source map so the editor can retain the selected table after Apply.
- Compare grouped totals and row counts with direct SQL. Test primary and lookup edits, a rename or removal of a join key, a duplicate introduced on the unique side, retry after a failed write, and save/reopen from snapshots after disconnecting PostgreSQL. Keep the existing one-source behavior covered.

### 3. Connect the picker and editor to the verified backend

- Open Power Query when the backend reports an eligible table. Show qualified names, default to the current primary if eligible, and swap the editor's fields and rows when the target changes. Label the selected table in the preview and Apply action.
- Scope recipes, preview results, and in-flight responses to the chosen member and workspace version. Let the user keep or discard unapplied steps when changing tables. Show dependency conflicts inline with a retry path. After success, activate the returned working model and keep the editor on the prepared table.
- Cover multiple eligible tables, navigation and target switching during a pending request, dependency errors, explicit retry, duplicate Apply, stale responses after unmount or identity change, and the one-table workflow in focused frontend tests. Run the production build.

## Acceptance scenario

Import `cases`, `case_status`, and `payments`. Open Power Query, select `payments`, and add a text cleanup or a derived field. Preview and apply it. The original model still opens, the working copy still uses `cases` as its primary, and a grouped payment total matches direct SQL. Save and reopen the working copy. A second recipe that drops an active join key is refused with the affected relationship identified and the working model remains usable. The user owns final browser acceptance.

## Verification and return

- Use disposable PostgreSQL and temporary catalog and snapshot storage. Run `python -m pytest -q -ra tests/primary_table_inference tests/test_saved_datasets.py tests/test_postgres_workspace.py tests/test_source_relationships.py tests/test_relationship_execution.py`, the focused React tests for changed components, `npm --prefix frontend/frontend run build`, `python .codex/hooks/agent_harness_check.py --phase-diff`, and `git diff --check`.
- Verify the complete import, select, preview, apply, save and reopen flow in the local Devstream browser with synthetic data. Return the commands and observed outcome, including the SQL comparison and the breaking-key refusal. User browser acceptance follows engineering verification.
- Return exact changed files, tests and build results, updated contract links, and any concrete blocker. Return implementation to Codex for integration review after end-to-end verification.
