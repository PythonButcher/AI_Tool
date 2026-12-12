# Power Query for multi-table PostgreSQL models

**Priority:** High. First in the next-work queue.

## User outcome

After importing several PostgreSQL tables, users can open Power Query and choose the table to prepare. They can preview and apply steps without exporting a file or reimporting the table into a separate workspace. Applying the recipe opens a new working copy of the full model with the prepared table in place. The user can then save and reopen that model through Data Hub.

## Current behavior and scope

The Data Tools and Workspace entry points require one workspace source. The backend's `_refine_input` also rejects workspaces with multiple sources or relationships. The existing preview and apply requests already carry `workspace_id`, `workspace_version`, `source_id`, and the steps, but the service resolves only the primary. The existing apply path creates a single-source working copy. Enabling the button depends on extending the server path to retain the full model. [App eligibility](../../../frontend/frontend/src/App.jsx#L124) · [Refine service](../../../backend/services/saved_datasets.py#L187) · [Saved dataset contract](../saved_datasets/README.md#api-contract)

Support one explicitly selected table per recipe in a multi-table PostgreSQL snapshot workspace, including primary and lookup tables and saved models reopened in Devstream. Use the selected snapshot's rows and schema. Keep the model primary and analysis grain governed by existing model rules. Joined views as Power Query inputs, cross-table transformations, and writing changes back to PostgreSQL are outside this delivery.

## Implementation order

### 1. Codex defines and verifies table-level preview

- Extend the server capability contract to identify eligible workspace members and why a source is unavailable. Expose it on PostgreSQL import, PostgreSQL reopen, and Data Hub model activation so every entry point provides the same answer.
- Resolve the requested source against the submitted workspace and version. Preview the recipe against the full stored snapshot and return its qualified identity, a bounded row sample, output schema and row count, source fingerprint, governance results, and the impact on model dependencies. Reuse the existing recipe engine and source resolution. Reject an out-of-workspace source or stale version and leave the workspace intact.
- Verify the route against disposable PostgreSQL imports with and without configured relationships. Cover a non-primary table, two tables with the same local name in different schemas, stale input, and the existing single-source route.

### 2. Codex implements apply, save, and reopen

- Apply to a new working copy of the whole model. Reuse unchanged source snapshots. Replace the selected member with the prepared snapshot and preserve aliases, layout, the primary role, and the configured analysis scope. Remap relationship endpoints and dependent object IDs to the new working copy and record the input snapshot, recipe, and derived source in lineage.
- Check dependencies against the actual transformed schema and rows before publishing. Revalidate affected links with the existing key, cardinality, and execution rules. Report changed key coverage when a valid transformation alters matches. Block Apply with named dependencies if a recipe breaks a configured join key, violates required cardinality, or leaves a saved metric or Business Object with unresolved fields. Keep the original model and active links available if the operation fails.
- Commit the derived source, workspace, relationship and object mappings, and retry receipt atomically. A retry with the same request ID and payload resolves to the same working copy. Recheck the workspace version and snapshot fingerprint during apply. Save Dataset should create or update a named model only on explicit save, with enough lineage and model state to reopen the prepared table and execute its relationships.
- Compare grouped totals and row counts with direct SQL. Test primary and lookup edits, a rename or removal of a join key, a duplicate introduced on the unique side, retry after a failed write, and save/reopen from snapshots after disconnecting PostgreSQL. Keep the existing one-source behavior covered.

### 3. Gemini implements the picker and editor integration after backend review

- Open Power Query when the backend reports an eligible table. Show qualified names, default to the current primary if eligible, and swap the editor's fields and rows when the target changes. Label the selected table in the preview and Apply action.
- Scope recipes, preview results, and in-flight responses to the chosen member and workspace version. Let the user keep or discard unapplied steps when changing tables. Show dependency conflicts inline with a retry path. After success, activate the returned working model and keep the editor on the prepared table.
- Cover multiple eligible tables, target switching during a pending request, dependency errors, duplicate Apply attempts, and the existing one-table workflow in focused frontend tests. Run the production build and return evidence to Codex for integration review.

## Acceptance scenario

Import `cases`, `case_status`, and `payments`. Open Power Query, select `payments`, and add a text cleanup or a derived field. Preview and apply it. The original model still opens, the working copy still uses `cases` as its primary, and a grouped payment total matches direct SQL. Save and reopen the working copy. A second recipe that drops an active join key is refused with the affected relationship identified and the working model remains usable. The user owns final browser acceptance.

## Kickoff

Goal: Start the high-priority backend plan for Power Query on multi-table PostgreSQL models. Define the capability and table-target preview contract, implement the first preview route milestone, and verify it against disposable PostgreSQL snapshots before opening an Apply or frontend handoff.
