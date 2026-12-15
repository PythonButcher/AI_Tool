Goal: Fix the six backend findings from the independent Phase 16 PostgreSQL primary-table inference review before issuing the PostgreSQL picker frontend handoff.

## Verdict And Ownership

- Review verdict: **Backend changes required**
- Owner: Codex (backend implementation, contracts, regression tests, and next-owner handoff)
- Frontend scope: Out of scope for this remediation step. Do not edit `frontend/` files or `GEMINI.md`. Preserve the current active gate and update it only after these backend fixes pass verification.
- Harness note: This review handoff was placed under `project_docs/active/reviews/` (instead of `project_docs/active/ai_hand_off/`, which is reserved for Codex-to-frontend handoffs). Because `project_docs/active/reviews/**` is listed under `review_only_allowed_paths` rather than `allowed_paths` in `phase_authorization.json`, `agent_harness_check.py` will report this file until Codex either adds it to `allowed_paths` or archives/removes it after applying the fixes.

## Required Active Docs

- `AGENTS.md`
- `project_docs/active/primary_table_inference.md`
- `project_docs/active/contracts/postgres_workspace.md`
- `project_docs/active/active_gate/README.md`
- `project_docs/active/status/project_execution_status.md`

## Target Files

- `backend/services/primary_table_inference.py`
- `backend/services/postgres_workspace.py`
- `tests/primary_table_inference/test_model_roles.py`
- `tests/primary_table_inference/test_postgres_import.py`
- `project_docs/active/contracts/postgres_workspace.md` (only if Finding 6 updates `primary: null` handling)

## Findings To Fix (Ordered By Impact)

### 1. High — Multi-column lookup tables stay `unknown` and block an established `subject`

- Location: `backend/services/primary_table_inference.py` lines 228–237 and 253–264.
- Defect: A table only becomes `reference` (`compact_attributes_on_unique_side`) when `len(dimensions) <= 1 and not (measures or times)`. Every lookup table in the existing 75 tests has at most one non-key column. In realistic schemas where `case_status` has `(status_id, status_code, status_name)` or `(status_id, label, is_closed)`, or `customers` has `(customer_id, name, segment)`, the lookup stays `unknown` (`insufficient_grain_evidence`). Even in a 3-table import where `cases` is already `subject` (`independent_parent_grain`) and `payments` is already `detail` (`dependent_on_subject_grain`), `viable` retains `[case_status, cases]` and returns HTTP 409 `postgres_primary_choice_required`.
- Reproduction: Import `[case_status(status_id PK, code, label), cases(case_id PK, status_id FK, opened_at, caption), payments(payment_id PK, case_id FK, amount)]` with `primary: case_status` (or `primary_mode: "auto"`). Observed: HTTP 409 with `case_status` as `unknown`, `cases` as `subject`, and `payments` as `detail`.
- Recommended fix: Keep the conservative `len(dimensions) <= 1` guardrail for isolated 2-table pairs so rich parents such as `cases(id, caption, division)` are not demoted below `payments`, and in the post-pass at lines 253–259 also classify a lookup leaf as `reference` when it is `verified`, has no `outgoing` edges, no `measures`, no `times`, no `identifying_children`, is not in a true 1:1 pair, and every incoming edge comes from an established `subject` (`incoming[identity] <= subjects`). Also review whether 2-table `[case_status(status_id, status_code, status_name), cases(case_id, status_id, opened_at, caption)]` should resolve cleanly without misclassifying a 2-dimension parent under a measure-only child.

### 2. High — Multiple foreign keys between the same two tables (`many_to_one` + `one_to_one`) poison the lookup as `one_to_one_grains`

- Location: `backend/services/primary_table_inference.py` lines 193–199 and 228–241.
- Defect: `symmetric` is a global set of table identities populated whenever any verified link has `cardinality == "one_to_one"`. When a fact table has two verified foreign keys to the same lookup (for example, `flights.origin_id -> airports` repeating as `many_to_one` and `flights.dest_id -> airports` non-repeating in the sample as `one_to_one`), `airports` is added to `symmetric`, excluded from `reference`, and assigned `role: "unknown"` with `reason_codes: ["one_to_one_grains"]` while `flights` is assigned `role: "fact"` with `rows_enriched_by_verified_lookup`, producing HTTP 409 with contradictory reasons.
- Reproduction: Create `airports(airport_id PK, name)` with 3 rows and `flights(flight_id PK, origin_id FK -> airports, dest_id FK -> airports, fare)` with rows `(1, 1, 2, 300)` and `(2, 1, 3, 400)`. Observed: HTTP 409 (`flights: fact`, `airports: unknown/one_to_one_grains`).
- Recommended fix: Track 1:1 links as unordered table pairs and populate `symmetric` after the link loop only from pairs `(a, b)` that are not already connected by a verified `many_to_one` relationship in either direction.

### 3. Medium — Reordered composite foreign keys break `identity_only_references`

- Location: `backend/services/primary_table_inference.py` lines 189–192.
- Defect: PostgreSQL allows `FOREIGN KEY (cb, ca) REFERENCES parent (b, a)` against `PRIMARY KEY (a, b)`. Line 190 compares ordered lists `key["fields"] == list(link.remote)` (`["a", "b"] == ["b", "a"]` is `False`), so an identity-only composite parent is missed when the child omits its FK columns.
- Reproduction: Create `parent(a, b, label)` with `PRIMARY KEY (a, b)` and `child(id, cb, ca, amt)` with `FOREIGN KEY (cb, ca) REFERENCES parent (b, a)`. Import `parent` with `columns: ["a", "b"]` and `child` with `columns: ["id", "amt"]`. Observed: HTTP 409 (`parent` stays `unknown` instead of `reference` with `identity_only_declared_reference`).
- Recommended fix: Replace `key["fields"] == list(link.remote)` at line 190 with `len(key["fields"]) == len(link.remote) and set(key["fields"]) == set(link.remote)`.

### 4. Medium — Constraint queries read columns the PostgreSQL role cannot `SELECT`

- Location: `backend/services/postgres_workspace.py` lines 145–208 and `backend/services/primary_table_inference.py` lines 72–81.
- Defect: `_selected_foreign_keys` and `_selected_identity_keys` read `pg_constraint` without filtering by readable columns or `pg_catalog.has_column_privilege(..., 'SELECT')`. Although unprojected column names are stripped before returning `grain_evidence` (no secret column names leaked), two problems remain: phantom empty-field entries (`fields: []` with `state: "unprojected"`, and `local_fields: [], remote_fields: []` with `state: "metadata_only"`) expose the existence of unauthorized constraints, and an unreadable `UNIQUE` constraint on a table without a readable PK makes `definitions` non-empty at `primary_table_inference.py` line 72, silently suppressing `observed_identifier` fallback on readable columns such as `id`.
- Reproduction: Grant `SELECT (id, label)` on `ref(id, secret_code UNIQUE, label)` and `SELECT (id, ref_id, amount)` on `fact(id, ref_id FK, secret_fk FK, amount)` to a restricted role. Observed: phantom empty-field key/relationship entries appear in `primary_recommendation`, and when `ref` has no readable PK, `id` is never profiled as an `observed_identifier`.
- Recommended fix: Filter `_selected_identity_keys` and `_selected_foreign_keys` so only constraints whose referenced columns are `SELECT`-readable by the connecting role (present in `readable[table]` or passing `pg_catalog.has_column_privilege(..., 'SELECT')`) enter inference. Keep constraints on *readable* columns that the user chose to omit from the projection so legitimate `metadata_only` evidence still works.

### 5. Low–Medium — Parent subjects with one temporal field and one measure fail the `subject` rule

- Location: `backend/services/primary_table_inference.py` lines 233–237.
- Defect: Line 234 checks `len(dimensions) + len(times) >= 2` and ignores `measures`. A parent entity such as `orders(id PK, customer_id FK, ordered_at date, total_amount numeric)` with `order_items` and `customers(id, name)` has two independent row attributes (`ordered_at` and `total_amount`) yet stays `fact` instead of `subject`, returning HTTP 409 between `orders` and `order_items`.
- Reproduction: Import `[customers(id, name), orders(id, customer_id, ordered_at, total_amount), order_items(id, order_id, qty)]` in auto mode. Observed: HTTP 409 (`orders: fact`, `order_items: fact`, `customers: reference`).
- Recommended fix: Update line 234 to require `len(dimensions) + len(times) >= 1 and len(dimensions) + len(times) + len(measures) >= 2` (or include `measures` in the subject attribute count while ensuring sparse measure-only parents still require choice).

### 6. Low — Decide and align `primary: null` handling in `primary_mode: "auto"`

- Location: `backend/services/postgres_workspace.py` lines 242–255 and `project_docs/active/contracts/postgres_workspace.md` line 19.
- Defect: `_parse_selection` checks `if "primary" in payload:` and calls `_table_key(None)`, returning HTTP 400 `invalid_postgres_request` when a caller sends `primary_mode: "auto"` with `primary: null` (whereas `columns: null` is accepted as omitted at line 235).
- Recommended fix: Either treat `primary: null` as omitted when `mode != "manual"` (still rejecting `primary: null` in `manual` mode) and document that in `contracts/postgres_workspace.md`, or keep strict rejection and explicitly instruct the picker handoff to omit the `primary` key whenever `primary_mode` is `"auto"`.

## Verified Baseline And Confirmed Picker Gap

- All 75 tests in `tests/primary_table_inference` and all 51 regressions in `tests/test_postgres_workspace.py`, `tests/test_source_relationships.py`, and `tests/test_relationship_execution.py` already pass on disposable PostgreSQL 17.
- The two modified tests in `tests/test_postgres_workspace.py` lines 439–468 legitimately needed `primary_mode: "manual"` and preserve all original relationship assertions.
- The frontend gap in `frontend/frontend/src/features/database/DatabaseConnectForm.jsx` is confirmed: lines 119–133 auto-prefill the first selected table into `primaryKey`, lines 145–155 omit `primary_mode`, and lines 14–18 and 65–66 flatten HTTP 409 `postgres_primary_choice_required` into a plain error string while discarding `primary_recommendation`. Once the backend fixes above pass, the picker handoff should specify automatic default (`primary_mode: "auto"`), deliberate manual selection for any table including the first (`primary_mode: "manual"`), and an inline 409 candidate chooser with manual retry that preserves all form selections.

## Acceptance Criteria

- Add focused regression tests covering Findings 1–5 (and Finding 6 if backend behavior changes), including both unit tests in `tests/primary_table_inference/test_model_roles.py` and real disposable PostgreSQL 17 HTTP tests in `tests/primary_table_inference/test_postgres_import.py`.
- Confirm zero regressions across all existing 75+ `tests/primary_table_inference` cases and all 51 tests in `tests/test_postgres_workspace.py`, `tests/test_source_relationships.py`, and `tests/test_relationship_execution.py`.
- Confirm zero skips, zero xfails, and clean repository governance checks.

## Verification Commands

- `python -m pytest --collect-only -q tests/primary_table_inference`
- `python -m pytest -q -ra tests/primary_table_inference` (with `AI_TOOL_DISPOSABLE_PG_PORT` set to a disposable PostgreSQL 17 cluster in a fresh temporary folder)
- `python -m pytest -q tests/test_postgres_workspace.py tests/test_source_relationships.py tests/test_relationship_execution.py`
- `python -m py_compile backend/routes/sql_fetch.py backend/services/postgres_workspace.py backend/services/primary_table_inference.py backend/services/semantic_grain.py backend/services/source_relationships.py`
- `python .codex/hooks/agent_harness_check.py`
- `python C:/Users/18022/.codex/skills/active-gate-governance/scripts/check_active_gate.py project_docs/active/active_gate .`
- `git diff --check`
