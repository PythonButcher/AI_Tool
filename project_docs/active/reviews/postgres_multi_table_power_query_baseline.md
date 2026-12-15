# PostgreSQL Multi-Table Power Query Verification Baseline

Goal: Provide an empirical disposable-PostgreSQL 17 baseline and direct-SQL reference for multi-table Power Query table preparation (`project_docs/active/future/postgres_multi_table_power_query.md`).

## 1. Executed Commands and Observed Results

All checks ran against a fresh disposable PostgreSQL 17.4 instance (`127.0.0.1`, `AI_TOOL_DISPOSABLE_PG_PORT=55440`, `pgfixture` role) with per-test temporary SQLite catalogs (`tmp_path / "catalog.sqlite"`) and isolated snapshot storage (`tmp_path / "snapshots"`). No skips, `xfail` markers, or unimplemented-route mocks were used.

| Command | Result | Details |
| --- | --- | --- |
| `python -m pytest -q -ra tests/primary_table_inference/test_power_query_baseline.py` | **8 passed in 3.91s** | 8 integration tests across modular suite (`test_power_query_baseline.py`, `power_query_support.py`, `power_query_single_table_cases.py`, `power_query_multi_table_cases.py`) covering single-table preview, apply/replay/conflict, real stale workspace version conflict, multi-table guard without links, cross-schema duplicate local table names, multi-table guard with active links, direct-SQL `LEFT JOIN` reference, and offline snapshot save/reopen. |
| `python -m pytest -q tests/test_saved_datasets.py tests/primary_table_inference/test_query_grain.py` | **22 passed in 19.45s** | 14 saved-dataset contract tests + 8 PostgreSQL primary-grain execution tests against the same disposable PostgreSQL 17.4 cluster. |
| `git diff --check` | **Clean (exit 0)** | Zero whitespace or patch formatting issues; production code, active gate, authorization, status, handoffs, and `GEMINI.md` untouched. |

## 2. Observed Workspace, Source, and Route Boundaries

Tracing `backend/routes/datahub_routes.py`, `backend/services/saved_datasets.py`, `backend/services/postgres_workspace.py`, and `backend/services/workspace_context.py` alongside the HTTP integration suite confirmed four current boundaries that Codex must account for:

1. **Two distinct `409` refusal paths on multi-table workspaces today (Observed):**
   - `saved_datasets._working_workspace` (`backend/services/saved_datasets.py#L96-L102`) enforces `workspace['version'] == request['workspace_version']` **and** `workspace['primary_source_id'] == request['source_id']` before calling `_refine_input`.
   - Consequently, calling `POST /api/datahub/refine-preview` or `POST /api/datahub/refine-working` on the **primary** member of a multi-table workspace reaches `_refine_input` (`backend/services/saved_datasets.py#L187-L189`) and returns `409 preparation_relationships_unsupported`.
   - Calling either route on a **non-primary** member of that same workspace (for example, `court.payments` when `court.cases` is primary, or `views.cases` when `court.cases` is primary) fails earlier in `_working_workspace` with `409 workspace_version_conflict`.
   - Neither refusal writes derived snapshot files, catalog sources, operation receipts, or Data Hub entries.
2. **Derived working copy collapses to a standalone `upload` source today (Observed):**
   - `apply_refine` (`backend/services/saved_datasets.py#L263-L268`, `#L312-L319`) calls `register_managed_upload(filename='prepared.table.json', ...)`, which creates a new single-source `standard` workspace (`version == 1`) whose derived source defaults to `source_kind: "upload"` and `name: "prepared.table.json"`.
   - For multi-table PostgreSQL preparation, replacing a member inside a copied model workspace must preserve `source_kind: "sql"` (so `_workbench_envelope` continues using `safe_json_records` for 64-bit integers outside JS safe integer precision), the qualified table display name (`schema.table`), the persisted member `alias` (used as `<alias>.<column>` in `relationship_execution`), `role` (`primary` vs. `lookup`), and canvas `position`.
3. **Cross-schema local table collisions rely on `source.name` vs. `member.alias` separation (Observed):**
   - Importing `court.cases` and `views.cases` together succeeds (`201`). `sources[*].name` stores qualified identities (`"court.cases"`, `"views.cases"`), while `workspace.sources[*].alias` disambiguates local names in selection/primary order (`"cases"`, `"cases_2"`). Target resolution in Refine must key off `source_id` within `workspace.sources` and surface qualified `source.name` in capabilities and dependency diagnostics.
4. **Private working copy vs. explicit Data Hub persistence (Observed):**
   - Neither `POST /api/postgres/workspaces` nor `POST /api/datahub/refine-working` adds entries to `GET /api/datahub/datasets`.
   - Explicit `POST /api/datahub/saved-datasets` (`kind: "current"`) inspects `saved_dataset_derivations` (`backend/services/saved_datasets.py#L363-L368`), promotes single-source prepared copies to `kind: "refined"`, and persists `lineage` (`parent_source_id`, `parent_content_fingerprint`, `parent_schema_version`). Reopening via `POST /api/datahub/datasets/<dataset_id>/open` reads exclusively from local managed snapshot files with zero PostgreSQL network calls.

## 3. Independent Direct-SQL Reference (`court` Fixture)

Computed independently from the fixture rows in `tests/primary_table_inference/conftest.py`:

- **Fixture inputs:**
  - `court.case_status`: 20 rows (`status_id` `1..20`, `label` `'Status 1'..'Status 20'`).
  - `court.cases`: 4 rows — `(1, 1, '2026-01-01', 'A')`, `(2, 2, '2026-01-02', 'B')`, `(3, 1, '2026-01-03', 'C')` (no payments), `(4, NULL, '2026-01-04', 'D')` (missing status key).
  - `court.payments`: 5 rows — `(1, 1, 10, '2026-01-06')`, `(2, 1, 20, '2026-01-07')`, `(3, 2, 35, '2026-01-08')`, `(4, 4, 5, '2026-01-09')` (case 4 has `status_id IS NULL`), `(5, NULL, 7, '2026-01-10')` (missing case key).
- **Expected grain & grand totals:**
  - Persisted model primary: `court.cases` (`model_primary_table = {"schema": "court", "table": "cases"}`).
  - Derived execution grain once declared FKs are active: `court.payments` (`source_alias: "payments"`, `derived: True`, `anchored_join_order: True`).
  - Joined row count: **5** (unique `payment_id` `1..5`; case `3` has no payments and is not multiplied into the `payments` grain).
  - Grand total `SUM(payments.amount)`: **`77`** (`10 + 20 + 35 + 5 + 7`).
- **Expected grouped breakdown `(COALESCE(cases.caption, '<Missing case>'), COALESCE(case_status.label, '<Missing status>'))`:**
  - `('A', 'Status 1')`: **2 rows**, sum = **`30`** (`10 + 20`)
  - `('B', 'Status 2')`: **1 row**, sum = **`35`**
  - `('D', '<Missing status>')`: **1 row**, sum = **`5`** (valid `case_id = 4`, `cases.status_id IS NULL`)
  - `('<Missing case>', '<Missing status>')`: **1 row**, sum = **`7`** (`payments.case_id IS NULL`)
- **Expected status-only rollup `COALESCE(case_status.label, '<Missing status>')`:**
  - `'Status 1'`: **`30`**, `'Status 2'`: **`35`**, `'<Missing status>'`: **`12`** (`5 + 7`).

Both `execute_analysis_context(resolve_active_model_analysis_context(workspace_id))` and `POST /api/analytics/query` match these exact PostgreSQL `LEFT JOIN` counts and sums in `test_direct_sql_reference_matches_active_court_model_grain_and_missing_key_totals`.

## 4. Scenario Matrix: Observed Baseline vs. Proposed Target Behavior

*Legend:* **Observed** = empirically verified in `test_power_query_baseline.py` today. **Proposed** = target behavior from `postgres_multi_table_power_query.md` for Codex implementation.

| Scenario | Current Result (Observed) | Intended Result (Proposed) | Verification Method & Direct-SQL Check |
| --- | --- | --- | --- |
| **1. Selecting a non-primary table** (`court.payments` when `court.cases` is primary) | **Observed:** Both `refine-preview` and `refine-working` return `409 workspace_version_conflict` (`_working_workspace` requires `source_id == primary_source_id`). No files or sources created. | **Proposed:** `refine-preview` returns `200` with `court.payments` qualified identity, bounded 100-row sample, unprefixed output schema/count (`5` rows), `source_fingerprint`, governance readiness, and dependency impact. `refine-working` returns `200` with a new working copy of the 3-table model where `court.cases` stays primary, `court.case_status` and `court.cases` reuse their snapshots, and `court.payments` points to the derived snapshot with remapped relationship IDs. | Assert `workspace.primary_source_id == cases_source_id`, `len(workspace.sources) == 3`, `payments` `source_id` changed while `cases` and `case_status` `source_id`s are reused, and post-apply grouped sum equals SQL:<br>`SELECT COALESCE(s.label, '<Missing status>'), SUM(p.amount + 5)::int FROM court.payments p LEFT JOIN court.cases c USING (case_id) LEFT JOIN court.case_status s USING (status_id) GROUP BY 1;` (if recipe adds/transforms `amount`). |
| **2. Identical table names in two schemas** (`court.cases` and `views.cases`) | **Observed:** Import succeeds (`201`) with `sources[*].name` `["court.cases", "views.cases"]` and aliases `["cases", "cases_2"]`. Preview on primary returns `409 preparation_relationships_unsupported`; preview on secondary returns `409 workspace_version_conflict`. | **Proposed:** Capability list and preview/apply resolve strictly by `(workspace_id, workspace_version, source_id)`. Preparing `views.cases` (`alias: "cases_2"`) transforms only that member's snapshot, preserves both qualified names and distinct aliases (`cases`, `cases_2`), and rejects any `source_id` outside `workspace.sources` with `409 source_not_in_workspace`. | Filter `views.cases` where `case_id <= 2`; verify `court.cases` still matches `SELECT COUNT(*) FROM court.cases` (`4`) while `views.cases` member matches `SELECT COUNT(*) FROM views.cases WHERE case_id <= 2` (`2`). |
| **3. Breaking an active join key** (removing or renaming `cases.case_id`, `payments.case_id`, or `case_status.status_id`) | **Observed:** Multi-table workspaces are blocked before dependency analysis (`409`). (Single-source Business Object key removal is already blocked with `409 refine_business_object_conflict`.) | **Proposed:** Preview reports the broken relationship / Business Object / metric dependency in its impact summary. Apply refuses with `409` naming the affected relationship(s)/object(s), rolls back any write, and leaves the original workspace, primary source, and active links intact. | Verify HTTP `409` details list the exact `relationship_id` linking `payments.case_id -> cases.case_id`; re-run unmodified model execution and confirm `COUNT(*) = 5, SUM(amount) = 77`. |
| **4. Introducing duplicate keys on the unique side** (for example, `replace_values` on `court.cases.case_id` or `court.case_status.status_id` creating duplicate lookup keys on a `many_to_one` target) | **Observed:** Blocked at multi-table guard (`409`). | **Proposed:** Revalidating affected links against the actual transformed rows detects unique-side cardinality violation (`many_to_one` / `one_to_one` lookup uniqueness broken), blocks Apply with `409` naming the violated relationship, and prevents silent row multiplication. | Without blocking, a duplicate `status_id = 1` in `case_status` would multiply `Status 1` payments from `30` to `60`:<br>`WITH dup_status AS (SELECT * FROM court.case_status UNION ALL SELECT 1, 'Dup') SELECT COUNT(*), SUM(p.amount) FROM court.payments p LEFT JOIN court.cases c USING (case_id) LEFT JOIN dup_status s USING (status_id);` -> `(7, 107)`. Assert Apply refuses (`409`) and active workspace stays at `(5, 77)`. |
| **5. Changed lookup coverage** (valid filter on `court.case_status` removing `status_id = 2`, or replacing `status_id` on a case) | **Observed:** Blocked at multi-table guard (`409`). | **Proposed:** Key uniqueness still holds (`status_id` remains unique on `case_status`), so Apply succeeds (`200`) and reports changed key coverage (`matched_distinct_keys` drops from `2` to `1`; `unmatched_distinct_keys` rises from `0` to `1`). Left-lookup semantics preserve all `5` payment rows while `case_id = 2` (`amount = 35`) shifts to `<Missing status>`. | Compare post-apply Datastream grouped totals to direct SQL with filtered lookup:<br>`WITH filtered_status AS (SELECT * FROM court.case_status WHERE status_id <> 2) SELECT COALESCE(s.label, '<Missing status>'), COUNT(*)::int, SUM(p.amount)::int FROM court.payments p LEFT JOIN court.cases c USING (case_id) LEFT JOIN filtered_status s ON s.status_id = c.status_id GROUP BY 1;`<br>Expected: `'Status 1': (2, 30)`, `'<Missing status>': (3, 47)`, total `(5, 77)`. |
| **6. Conflicts during apply** (stale `workspace_version`, drifted `source_fingerprint`, exact `request_id` replay, conflicting `request_id` reuse, failed SQLite commit) | **Observed (single-table):** Stale `workspace_version` -> `409 workspace_version_conflict`; drifted `source_fingerprint` -> `409 saved_dataset_dependency_changed`; exact `request_id` replay -> `200` same working copy; conflicting `request_id` reuse -> `409 save_request_reused`; zero leaked snapshots. | **Proposed:** Preserve all four conflict and idempotency guarantees atomically across multi-table working-model creation (derived snapshot file, workspace copy, remapped relationships/Business Objects, derivations lineage, and `workspace_refine_operations` receipt committed or rolled back together). | Advance workspace via `PATCH .../position` or `POST .../relationships` before Apply -> assert `409 workspace_version_conflict`; inject SQLite trigger failure on `workspace_refine_operations` -> assert `500`, zero new snapshot files, and clean retry. |
| **7. Save and reopen of a prepared model** (offline from PostgreSQL) | **Observed (single-table):** Explicit `POST /api/datahub/saved-datasets` (`kind: "current"`) saves `kind: "refined"` with parent `lineage`; `POST /api/datahub/datasets/<id>/open` restores all `120` rows with `psycopg.connect` patched to fail. | **Proposed:** Saving a working model containing one or more prepared tables (`kind: "current"` -> `"model"`) persists full model memberships, remapped relationships/objects, analysis scope, and per-member derivation lineage. Reopening with `psycopg.connect` blocked restores the prepared model, capability flags, and joined totals matching direct SQL. | Patch `psycopg.connect` to fail; call `POST /api/datahub/datasets/<id>/open` and `POST /api/analytics/query`; assert row count, `<alias>.<field>` schema, prepared table lineage, and grouped sums match the reference SQL query for the applied recipe. |

## 5. Exact Assertions Codex Should Add or Change

When Codex enables table-level Refine, update the modular baseline suite under `tests/primary_table_inference/` (`test_power_query_baseline.py` entrypoint + `power_query_support.py`, `power_query_single_table_cases.py`, and `power_query_multi_table_cases.py`) as follows:

1. **Keep unchanged as permanent regressions (`power_query_single_table_cases.py` and `power_query_multi_table_cases.py`):**
   - `test_single_table_preview_counts_full_snapshot_bounds_sample_and_leaves_catalog_unchanged`
   - `test_apply_and_retry_returns_full_working_copy_replays_idempotently_and_rejects_conflicting_reuse`
   - `test_stale_workspace_version_is_rejected_without_creating_derived_copy`
   - `test_direct_sql_reference_matches_active_court_model_grain_and_missing_key_totals`
   - `test_save_and_reopen_prepared_postgres_copy_uses_stored_snapshots_without_connecting`
2. **Replace in Milestone 1 (table-level preview):**
   - Replace the `409` assertions in `test_current_guard_refuses_multi_table_workspace_without_links` (preview portion) and `test_current_guard_refuses_same_local_table_name_across_two_schemas` with `200` preview assertions:
     - `preview["row_count"]` equals the selected member's transformed row count (`5` for `court.payments`, `4` for `court.cases` / `views.cases`).
     - Qualified member identity (`schema`, `table`, `source_id`, `alias`) matches the requested member rather than defaulting to `workspace.primary_source_id`.
     - Submitting an unknown/out-of-workspace `source_id` returns `409 source_not_in_workspace` (not `workspace_version_conflict`).
     - Snapshot directory count (`3` files) and workspace version remain unchanged.
3. **Replace in Milestone 2 (multi-table apply, dependency validation, save/reopen):**
   - Replace `test_current_guard_refuses_multi_table_workspace_with_active_links` with:
     - **Valid non-primary apply (`court.payments`):** Apply a value cleanup / filter or derived column on `court.payments`; assert `200`, new `workspace_id`, `workspace.primary_source_id` is still `court.cases`, `cases` and `case_status` `source_id`s are reused (`len(snapshots) == 4`, not `6`), active relationship IDs are remapped to the new `payments` `source_id`, original workspace + links remain unchanged via `GET /api/data-workspaces/<old_ws_id>`, and grouped totals match direct PostgreSQL `LEFT JOIN`.
     - **Blocked dependency apply:** Apply `remove_columns: ["case_id"]` on `court.payments` and `replace_values` duplicating `status_id = 1` on `court.case_status`; assert `409` with the affected `relationship_id` named in `error`, snapshot count unchanged, and active model execution unchanged at `(5, 77)`.
     - **Coverage shift & offline save/reopen:** Filter `court.case_status` (`status_id != 2`), assert coverage diagnostic shows `1` unmatched key and grouped status sums equal `{'Status 1': 30, '<Missing status>': 47}`, then `POST /api/datahub/saved-datasets` (`kind: "current"`) and `POST /api/datahub/datasets/<id>/open` with `psycopg.connect` patched to fail.

### First Verification Case Codex Should Carry Into Backend Implementation

Start Milestone 1 with **non-primary preview on `court.payments` inside the 3-table `court` workspace (both unlinked and with active links)**:
- Import `[court.case_status, court.payments, court.cases]` (`court.cases` inferred as primary) and call `POST /api/datahub/refine-preview` with `source_id = payments_source_id`.
- Separating member resolution (`source_id in workspace.sources`) from stale-version checking in `saved_datasets._working_workspace` is the first code gate that unblocks every downstream multi-table preview, cross-schema disambiguation, and dependency-impact test while preserving `409 workspace_version_conflict` for true version drift and `409 source_not_in_workspace` for foreign source IDs.

## 6. Contract Decisions Required Before Frontend Implementation

Inspecting `frontend/frontend/src/App.jsx` (`#L124-L132`, `#L195-L221`, `#L254-L277`) against the backend envelopes surfaced three contract decisions Codex must lock down before opening the Gemini picker/editor handoff:

1. **Unified capability contract across all four activation envelopes:**
   - Currently, `POST /api/datahub/datasets/<id>/open` returns `capabilities: { refine: bool, save_kind: str }`, whereas `POST /api/postgres/workspaces`, `POST /api/postgres/workspaces/<id>/open`, and `POST /api/datahub/refine-working` omit `capabilities` (`App.jsx:127` hardcodes `activeWorkspace.sources?.length === 1`).
   - Codex must define one canonical `capabilities` object (for example, `capabilities.refine` boolean plus `capabilities.refine_members`: ordered list of `{ source_id, name, schema_name, table_name, alias, role, eligible, unavailable_reason }`) and return it identically across PostgreSQL import, PostgreSQL reopen, Data Hub open, and `refine-working`.
2. **Loading unprefixed schema and initial rows when switching the target table in Power Query:**
   - On PostgreSQL import/reopen, `full_data` contains only the **primary** table's rows (lookup members in `sources` only carry a 5-row `preview`). On Data Hub model open (`POST /api/datahub/datasets/<id>/open`), `full_data` and `schema` contain the **joined** execution frame with `<alias>.<field>` column names rather than any single table's raw unprefixed columns, and `sources` is not included in the response.
   - Furthermore, `saved_datasets._request` (`backend/services/saved_datasets.py#L69`) currently rejects `steps: []` with `400 invalid_save_request`.
   - **Decision needed:** Allow `steps: []` on `POST /api/datahub/refine-preview` (while keeping non-empty `steps` required on `POST /api/datahub/refine-working`) so selecting any eligible member immediately returns its authoritative unprefixed `schema`, `row_count`, 100-row `preview`, `source_fingerprint`, and dependency baseline through one endpoint — or define a dedicated member-preview route.
3. **Post-Apply envelope and prepared-table focus:**
   - Step 3 of `postgres_multi_table_power_query.md` requires: *"After success, activate the returned working model and keep the editor on the prepared table."*
   - When the user refines a lookup table (`court.payments`), the returned working model still has `workspace.primary_source_id == cases_source_id`, while `payments` receives a **new** derived `source_id`. `POST /api/datahub/refine-working` must therefore return both the full working model envelope (`workspace`, `sources`, `capabilities`, active-model `analysis_context` / `full_data`) **and** explicit derivation mapping (such as `prepared_source_id` / `replaced_source_id` or `identity_map.source_ids`) so the editor can rebind cleanly to the new `payments` `source_id` without snapping back to `cases`.
