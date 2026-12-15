**Archived reference.** The initial picker handoff is preserved for integration review. Use the sole active gate for current work.

Goal: Let users save a PostgreSQL model with an automatic primary table, deliberately select any imported table, and resolve an ambiguous recommendation in the picker.

## User Value

Users can let the model choose the table that best represents their data. If the choice is unclear, they can compare the candidates and continue without re-entering their selection or connection details.

## Readiness Evidence

**Frontend Readiness**: `backend_contract_ready`

The Phase 16 backend passed 89 recommendation tests and 51 regressions on disposable PostgreSQL 17. Gemini independently confirmed the results. The picker still initializes `primaryKey` to the first selected table and sends it through `saveModel` without `primary_mode`. Its generic `perform` error handler keeps the message and drops the structured choice response.

## Required Context

- `AGENTS.md`
- `project_docs/active/active_gate/README.md`
- `project_docs/active/status/project_execution_status.md`
- `project_docs/active/status/phase_authorization.json`
- `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md`
- `project_docs/active/contracts/postgres_workspace.md`
- `tests/primary_table_inference/test_postgres_import.py` for the verified request and retry behavior

## Scope And Target Files

- `frontend/frontend/src/features/database/DatabaseConnectForm.jsx`
- `frontend/frontend/src/features/database/DatabaseConnectForm.test.jsx`

**Required Change Coverage**: all target files

**Maximum Diff Lines**: 250

**Inline Styles**: forbidden

**Async Mutation**: yes

**Preserved Controls**: Preserve database discovery, column projection and ordering, model naming, saved model open and delete, and preview without saving. Test: keep the existing discovery and explicit column test, saved-workspace retry test, preview-only test, and duplicate-name deletion test passing. Assert the chosen columns and name survive the new conflict and retry.

Use the existing form styles. Keep other views, server behavior, saved-model storage, relationship activation, and documentation beyond this handoff outside the implementation scope.

## Proven API Contract

The changed call is `POST /api/postgres/workspaces`, with JSON in `Content-Type: application/json` and no path or query parameters. Leave all other picker endpoints and request bodies as they are. The request contains `connection`, `name`, `tables`, and `primary_mode`. `connection` retains `host`, `port`, `user`, `password`, `dbname`, and `sslmode`. `tables` retains each `{ schema, table, columns }` with the selected columns in their existing order.

- `type QualifiedTable = { schema: string, table: string }`
- `type Connection = { host: string, port: string | number, user: string, password: string, dbname: string, sslmode: "prefer" | "require" | "verify-full" | "disable" }`
- `type ImportRequest = { connection: Connection, name: string, tables: (QualifiedTable & { columns: string[] })[] } & ({ primary_mode: "auto", primary?: never } | { primary_mode: "manual", primary: QualifiedTable })`
- `type KeyEvidence = { fields: string[], kind: "declared_subject" | "primary_key" | "unique_constraint" | "observed_identifier", state: "unprojected" | "empty" | "incomplete" | "repeated" | "verified", missing_rows: number | null, distinct_keys: number | null }`
- `type RelationshipEvidence = { source: QualifiedTable, target: QualifiedTable, local_fields: string[], remote_fields: string[], kind: "declared_foreign_key" | "profiled_field_match", state: "metadata_only" | "incompatible_types" | "verified" | "weak", cardinality: "one_to_one" | "many_to_one" | null, usable_for_join: boolean, matched_distinct_keys?: number, unmatched_distinct_keys?: number, missing_source_rows?: number }`
- `type Candidate = QualifiedTable & { role: "subject" | "fact" | "detail" | "reference" | "bridge" | "unknown", reason_codes: string[], grain_evidence: { row_count: number, keys: KeyEvidence[], dimension_fields: string[], measure_fields: string[], temporal_fields: string[], relationships: RelationshipEvidence[] } }`
- `type Recommendation = { candidates: Candidate[] } & ({ status: "recommended", recommended_table: QualifiedTable } | { status: "requires_choice", recommended_table: null })`
- `type ImportSuccess = { workspace: object, analysis_context: object, source: object, sources: object[], data_preview: object[], full_data: object[], semantic_model: object, governance_readiness: object, model_primary_table: QualifiedTable, primary_recommendation: Recommendation }`
- `type ChoiceRequired = { error: { code: "postgres_primary_choice_required", message: string }, primary_recommendation: Extract<Recommendation, { status: "requires_choice" }> }`
- `type OtherFailure = { error: { code: string, message: string }, governance_readiness?: { reasons?: { message?: string }[], next_action?: string | null } }`

On HTTP 201, pass the complete response to the existing activation callback and close once. The server owns `model_primary_table`. A successful manual response can contain `primary_recommendation.status: "requires_choice"`. Only an import HTTP 409 with `error.code: "postgres_primary_choice_required"` and valid `primary_recommendation` opens the chooser. HTTP 409 on saved-model reopen can use `postgres_snapshot_unavailable` and stays in the existing error path. A choice-required response creates zero saved models. Retry the same request with manual intent and the chosen qualified identity. Always omit `primary` in automatic mode. JSON `primary: null` returns HTTP 400.

Other import errors use the existing display and an explicit retry. Safe HTTP status and code combinations are 400 `invalid_postgres_request`, 403 `postgres_access_denied`, 422 `postgres_selection_unavailable`, `postgres_snapshot_limit`, `postgres_snapshot_type`, or `postgres_snapshot_blocked`, 500 `postgres_storage_unavailable`, and 502 `postgres_connect_failed` or `postgres_read_failed`. A network failure may have no response body. Preserve the existing display of governance guidance when provided. Import defines no 404 or empty success response.

## Representative Fixtures

- Automatic request includes `"primary_mode":"auto"` and omits `primary`. The same selection retried with `"primary_mode":"manual","primary":{"schema":"court","table":"case_status"}` explicitly keeps the first selected table.
- HTTP 201 fixture extends the existing activation fixture with the remaining documented envelope fields. The picker fields for a single selected cases table can be `"model_primary_table":{"schema":"court","table":"cases"}` and `"primary_recommendation":{"status":"recommended","recommended_table":{"schema":"court","table":"cases"},"candidates":[{"schema":"court","table":"cases","role":"unknown","reason_codes":["insufficient_grain_evidence","only_selected_table"],"grain_evidence":{"row_count":1,"keys":[{"fields":["id"],"kind":"primary_key","state":"verified","missing_rows":0,"distinct_keys":1}],"dimension_fields":[],"measure_fields":[],"temporal_fields":[],"relationships":[]}}]}`.
- HTTP 409 fixture uses `{"error":{"code":"postgres_primary_choice_required","message":"Choose the table whose rows represent your model."},"primary_recommendation":{"status":"requires_choice","recommended_table":null,"candidates":[{"schema":"sales","table":"inventory","role":"unknown","reason_codes":["insufficient_grain_evidence"],"grain_evidence":{"row_count":2,"keys":[],"dimension_fields":[],"measure_fields":["stock"],"temporal_fields":[],"relationships":[]}},{"schema":"sales","table":"orders","role":"unknown","reason_codes":["insufficient_grain_evidence"],"grain_evidence":{"row_count":2,"keys":[],"dimension_fields":[],"measure_fields":["amount"],"temporal_fields":[],"relationships":[]}}]}}`. Reuse that `primary_recommendation` in the manual HTTP 201 retry for the same selection, with `model_primary_table` set to the manual choice.
- Generic error fixtures use the exact status and code above with a safe server `message`. For a malformed choice response, use the same 409 error with missing recommendation evidence and verify the generic error path and preserved form. For service offline, reject the Axios request without `response`.

## Required UI States

- Default the existing **Primary table** control to **Automatic**. Each selected table remains selectable by qualified identity. Changing or removing the selected manual table must never implicitly select another table. If removed, return to Automatic.
- On choice-required, show an inline, accessible candidate chooser beside the primary control. Include qualified labels, plain-English roles and reasons from server evidence, and a manual retry action enabled only after the user chooses a current candidate. Use a neutral fallback for new reason codes. Keep the draft fields and table projections. An unrelated failure keeps the existing error behavior and can be retried explicitly.
- Changing the connection, selected tables, or projected columns invalidates the displayed recommendation. Search and model-name edits leave the recommendation applicable to the same table projection. Disable submit if the name, table selection, or column projection is invalid. Existing pending status and disabled controls apply to both submits. A deferred response must not activate another form or identity.
- Verify keyboard focus and error announcement for the inline choice and retry. Use the existing picker layout at narrow widths and in both host themes.

## State Ownership

Use existing Axios requests and the current single-request guard. The server owns the recommendation and chosen model identity. Keep the draft mode, qualified choice, and current conflict evidence local to the picker. Keep existing abort-on-unmount and response guards. There is no polling or URL state for this flow. Preserve the parent callback and existing saved-model listing and refresh behavior.

## Async Mutation Acceptance

**In-Flight Navigation**: Keep in-panel navigation disabled while saving. Test: `blocks picker navigation while import is pending` defers the response and asserts Change connection and Preview without saving are disabled until settlement.

**Concurrent Edits**: Lock the submitted projection during the request and discard conflict evidence after a later projection edit. Test: `clears the choice when the table projection changes` checks controls stay disabled pending, edits a column after 409, then checks the next request uses the edited projection in automatic mode.

**Failure Retry**: A service or storage failure retains the draft and waits for a deliberate retry. Test: `keeps the draft after a failed import and retries only on submit` asserts request count and the full retry payload.

**Conflict Or Duplicate**: A 409 keeps the picker open until a candidate is chosen. Test: `shows candidate reasons and retries the first selected table once` asserts no activation on 409, exact manual retry with the original projection, blocked duplicate submits, and exactly one activation on 201 even if the recommendation still requires choice.

**Identity And Unmount**: Closing the component aborts the pending request. Test: `ignores a late import response after unmount` asserts the signal is aborted and a deferred response never activates or closes another model.

## Verification And Stop Point

- Add a focused automatic success test for status selected first. Assert the save request omits `primary` and the returned case model is activated. Preserve the existing manual non-first case and add a deliberate first-table manual choice before any conflict.
- Verify that qualified names distinguish tables across schemas, and that a 409 without valid choice evidence stays in the normal error path.
- Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand --runTestsByPath src/features/database/DatabaseConnectForm.test.jsx`, `npm --prefix frontend/frontend run build`, `git diff --check`, and `git diff --name-only`.
- Return the changed files and exact test and build results in the designated Gemini desktop conversation for the user to relay. Stop for Codex integration review. Keep the active gate, status, authorization, backend, and protected Gemini instruction files out of the diff. The user owns browser acceptance.
