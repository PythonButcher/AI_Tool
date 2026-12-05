Completed reference. Codex reviewed the detail return and verified all nine focused UI tests, including narrow layouts, exact links, fallback copying, and file actions. The production build passed.

Goal: Keep report detail within narrow viewports and finish verification of stable and exact-version links.

REPAIR REQUIRED

## Repair Blocker

**Observed Source**: `publishing_portal/src/reportDetail.css` lets the asset metadata grid inherit the SHA-256 code's intrinsic width. The combined fixture has 436 px page width at both 390 px and 320 px. `publishing_portal/test/portal.test.mjs` matches two current-release links in a historical report. `publishing_portal/src/ReportDetail.jsx` sets an unseen clipboard failure state, leaving a silent control.

**Expected Contract**: Constrain the asset metadata grid content and preserve table-only horizontal scrolling. Use an exact accessible locator for the stable link. Either make the generated links selectable when clipboard permission is unavailable or simplify to the working stable and version anchors.

**Regression Test**: `publishing_portal/test/portal.test.mjs` — `desktop and narrow layouts fit in both themes; mobile navigation and keyboard focus work`; the actual report body fits at 390 and 320 px in both themes. The historical link assertion must pass as well.

**Return Evidence**: Report the CSS constraint, stable-link locator, and clipboard decision. Codex will rebuild and rerun the nine Portal tests and live smoke.

For this repair edit only the three files named above and the explanatory copy in `publishing_portal/src/ReportAssets.jsx`. Explain that a compatible Reporting Services tool renders the RDL file. The scope below records the files from the initial detail assignment for the repository validator.

## User Value

Readers can open a report, see which data and files were released, inspect supported previews, and download the approved workbook or definition. Readers can copy or revisit a stable report link or the link for the exact version they are using.

## Readiness Evidence

**Frontend Readiness**: frontend_repair_only

Twenty-nine Portal backend tests passed. The live contract tests exercised disposable dev and user sessions, workbook and RDL intake, pinned downloads, exact bytes, current and pinned audience rules, rollback and legacy snapshot migration. The Reports library passed six browser tests and the Portal build.

## Required Context

For current context see the [active gate](../active/active_gate/README.md), [status](../active/status/project_execution_status.md), [authorization](../active/status/phase_authorization.json), [frontend guardrail](../active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) and [private reports contract](../active/contracts/publishing_portal_reports.md).

## Scope And Target Files

Edit `publishing_portal/src/Publications.jsx`, `publishing_portal/src/main.jsx` and `publishing_portal/src/styles.css` where needed for the reader detail. Decompose as you see fit using any of `publishing_portal/src/ReportDetail.jsx`, `publishing_portal/src/ReportPreview.jsx`, `publishing_portal/src/ReportAssets.jsx`, and `publishing_portal/src/reportDetail.css`. Update `publishing_portal/test/portal.test.mjs` and `publishing_portal/test/platform-browser.mjs`. Set the startup tab title in publishing_portal/index.html to Reports. The checkout also contains reviewed library-slice changes in `publishing_portal/src/Library.jsx` and `frontend/frontend/src/components/layout/platformHubData.js` that the validator tracks across both assignments.

**Required Change Coverage**: Report detail and both test scripts.
**Maximum Diff Lines**: 2300
**Inline Styles**: forbidden
**Async Mutation**: no
**Preserved Controls**: Existing publication routes, Reports navigation and filters, publisher snapshot release form, Hub link, shared sign-in, and theme controls remain usable. Test: use the existing pinned legacy snapshot and both publisher entry paths.

Gemini owns component structure, hierarchy, spacing, layout, copy, navigation within the reader detail and interaction design. Keep access behavior and wire fields contract-accurate. Preserve unrelated work. Backend, live credentials, project status and protected files are outside the assignment.

## Proven API Contract

- Stable view GET /api/publishing/v1/reports/{publication_id}, pinned view GET /api/publishing/v1/reports/{publication_id}/versions/{version_id}. Shared cookie, no request body. Browser URLs remain /publications/{publication_id} and /publications/{publication_id}/versions/{version_id}.
- On 200, read publication_id, version_id, current_version_id, publisher_actor_id, released_at, title, scope_label, as_of, source_app, has_snapshot, snapshot and assets. Snapshot is null or a v1 table with columns [{id,label,type}] and rows of typed cells (including null). Supported column types are text, integer, decimal as a precision-preserving string, date, and boolean. An asset has asset_id, kind, filename, media_type, byte_length and sha256. Excel includes workbook.sheets [{name,row_count,column_count,rows,truncated?}]. A sheet can have null rows and counts. RDL includes definition {schema_version:"2016",parameter_names:["Period"]}. See the full contract for precise limits and visibility.
- Download links use GET /api/publishing/v1/reports/{publication_id}/versions/{version_id}/assets/{asset_id}, using the exact IDs read from the detail response even when the user opened the stable browser URL. Leave attachment headers and bytes to the service. Return 401 prompts sign-in, 404 shows the same safe unavailable state for missing and denied, and service failures expose retry. Clear or abort stale responses on identity and location changes.

## Reader Experience

Show the report title, scope, publisher, source, data as-of date, release date and current or pinned version. Provide working stable and exact-version links. Show sections for the actual data preview and Excel workbook or RDL definition assets. Present the approved snapshot when available and allow selecting previewable workbook sheets. Use bounded paging and type-aware sorting or filtering. State whether a control applies to the approved snapshot or only the available workbook preview, and indicate clipped previews and unavailable sheets. Preserve leading-zero text and decimal precision. Show RDL schema and parameter names and explain that the Portal serves the definition file. Keep keyboard navigation, visible focus, both themes and a narrow layout usable. Design choices within these requirements are yours.

## Verification And Stop Point

Extend the focused Portal fixtures to cover report detail, pinned links, supported previews, sorting or filtering, a missing or denied report, and an authorized download path. The existing Windows platform browser runner passes report_files via stdin in the format {excel:{filename,base64},rdl:{filename,base64}}. In its disposable reader and publisher profiles, use the publisher's session and CSRF token to POST the exact real files to the Reports review and release endpoints. Then open the package from the signed-in reader's real Reports list, verify workbook leading-zero text and RDL parameter metadata, revisit the pinned link and compare both browser downloads to the fixture bytes. Preserve the existing Devstream snapshot and Slipstream CSV assertions. A single report carrying both attachments is sufficient for this live flow.

Run npm.cmd --prefix publishing_portal run build, npm.cmd --prefix publishing_portal test, and python tests/run_datastream_platform_browser.py where allowed. Codex will run the same verification when command permissions are unavailable. Return only the scoped source and test changes and verification evidence. The user makes the final browser acceptance decision.
