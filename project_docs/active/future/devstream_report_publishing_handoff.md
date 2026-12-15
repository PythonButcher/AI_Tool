Goal: Let a Devstream publisher review and release an Excel workbook or an RDL definition from Data Hub or the selected Analytics result, then open the confirmed report in the private Publishing Portal.

Paused by the user. Reactivate the publishing gate before assigning this handoff.

## User Value

A publisher can choose the data and format, review exactly what the reader will receive, and get links to the report and the released version.

## Readiness Evidence

**Frontend Readiness**: `backend_contract_ready`

`tests/test_devstream_report_publishing.py` runs the Devstream and Portal APIs on disposable loopback endpoints. It checks a named saved dataset, a filtered workbook, an exact selected Analytics result with RDL and companion data, a lost Portal receipt, and stable and pinned reads with a separate reader after Devstream stops. The existing Data Hub link opens the Portal snapshot form. Analytics has an exportable result but no report release action.

## Required Context

Read `project_docs/active/active_gate/README.md`, `project_docs/active/status/project_execution_status.md`, `project_docs/active/status/phase_authorization.json`, `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md` and the [Devstream producer contract](../contracts/devstream_report_publishing.md). Read the linked Portal contract for asset metadata. Read `backend/devstream_reports.py` only as needed to confirm the API.

## Scope And Target Files

Build one shared review-and-release flow with two entry points. Keep the current Data Hub snapshot link, Analytics exports and drill actions. Use the current successful Analytics result and its original request. Publish the selected result page and show its range or truncation. Use `executionQuery` in `analyticsModel.js` with the captured executed config and, for inline results, the original attachment context. Require a fresh run when the result is stale, lacks `result_fingerprint`, or has lost its matching input. Represent only columns actually returned by the selected result.

- `frontend/frontend/src/setupProxy.js` routes `/api/publishing/v1/devstream-reports` to the configured Devstream API port before the generic Publishing service rule. Keep Hub test-session and other Publishing routes on their existing paths.
- `frontend/frontend/src/features/database/DataHubWindow.jsx` opens the shared report flow on the selected dataset.
- `frontend/frontend/src/features/analytics/AnalyticsShell.jsx` and, only if needed to retain the exact request, `analyticsModel.js` attach the shared flow to the current Analysis result.
- `frontend/frontend/src/features/publishing/ReportPublishDialog.jsx`, `ReportPublishDialog.css` and `ReportPublishDialog.test.jsx` hold the shared interaction, styling and focused tests. A focused client helper may live in the same directory.

**Required Change Coverage**: Implement the proxy, both source entry points, the shared flow and focused tests.

**Maximum Diff Lines**: none

**Inline Styles**: forbidden (CSS custom-property bridges like '--token' remain permitted)

**Async Mutation**: yes

**Preserved Controls**: Keep Data Hub snapshot publishing and source selection, and keep Analytics export and drill actions. Test: `preserves existing snapshot and Analytics actions` checks both entry points with a usable legacy action.

Exclude Portal UI, Slipstream, release scheduling, RDL execution, a version management interface, and backend or status changes.

## Proven API Contract

Use the full [producer contract](../contracts/devstream_report_publishing.md) for exact fields and errors. Retrieve Data Hub field suggestions with GET `/datasets/{dataset_id}`. POST `/review` with `command` as a JSON string in `FormData` and `rdl` as a file only for RDL. Present `selection`, `columns`, `preview.rows`, `package`, `view_actor_ids`, `assets` and `snapshot_sha256` from the response. Page with GET `/reviews/{review_id}/rows?offset={next_offset}`. POST `/reviews/{review_id}/release` with JSON `{ "confirm_snapshot": false }` for a workbook or RDL alone and `{ "confirm_snapshot": true }` only after separate confirmation of the companion data. Prefix all paths with `/api/publishing/v1/devstream-reports`. Use the same-origin session cookie and `X-Datastream-CSRF` on POST. Render `stable_url` and `pinned_url` only after the 201 receipt.

Use `null` for `preview.next_offset` at the end, and allow `preview.rows: []` with `row_count: 0`. Use string values such as `"00047"`, `"125.75"` and `"2026-11-30"` in review fixtures. Exercise errors with `{ "code": "selection_changed", "error": "The source changed. Review the current selection again." }` and `{ "code": "portal_unavailable", "error": "The Publishing Portal did not respond. Retry when it is available." }`.

## Required UI States

Provide a discoverable report action in the Data Hub details and alongside the selected Analytics result's existing actions. Open a shared form with the source, ordered column names and types, filters or selected Analytics scope, title, scope label, as-of date, output format and fixed recipient. Support adding Data Hub filters using the structured Analytics filter contract. Show an RDL file picker and optional separately confirmed data snapshot for RDL. Use the server review to present paginated data, exact file name and metadata, review expiry and the fixed recipient before release. Editing any input invalidates the review. Keep review and release pending states distinct. Show readable empty, unavailable, validation, stale source, missing review and offline states. Use accessible labels, keyboard controls, focus and error announcements with the existing Devstream theme.

## State Ownership

The API owns reviewed rows and file metadata and the release receipt. The form owns draft fields, the selected file and confirmation state for its current review only. Keep the review ID and confirmation usable for an explicit retry after a lost response. Avoid persisting private result rows or local RDL bytes in browser storage. Reset on user or session changes. Use the usual application origin for all API requests.

## Async Mutation Acceptance

**In-Flight Navigation**: Ignore a response after the dialog closes or its originating selection changes. Test: `ignores a late review after dismissal` resolves a deferred 200 after closing and checks that the old review stays closed.

**Concurrent Edits**: Only display a review for the exact inputs that produced it. Test: `requires fresh review after editing the projection` checks that a change disables release until a fresh review returns.

**Failure Retry**: Preserve the reviewed request after a service failure and retry only on explicit action. Test: `retries an uncertain release using the same review` verifies the release path and confirmation match and that no link appears before 201.

**Conflict Or Duplicate**: Prevent duplicates while pending and require a fresh review for a stale source. Test: `blocks duplicate release and recovers from a stale source` checks request count and the review replacement action.

**Identity And Unmount**: Clear private preview and suppress updates from an old identity. Test: `drops reviewed data when the signed-in session changes` verifies that a pending response cannot restore it.

## Acceptance And Control Return

- Confirm both entry points use the same flow and represent the exact selection and fixed reader.
- Verify the generated Excel route and the RDL route with separate companion confirmation. Only confirmed 201 responses produce Portal links.
- Keep the existing snapshot actions, Analytics export and drill behavior, and unrelated account routes working.
- Run `npm.cmd --prefix frontend/frontend test -- --watchAll=false --runInBand ReportPublishDialog` and `npm.cmd --prefix frontend/frontend run build`. Return changed files, test and build evidence, and local service availability to Codex for integration review. Stop after this handoff. The user owns browser acceptance.
