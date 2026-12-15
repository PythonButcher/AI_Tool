Completed reference. Codex verified all six library tests, the Portal production build and the absence of the featured demo report from the built product.

Goal: Restore passing Reports library acceptance checks and align the Hub Portal copy with the available controls.

REPAIR REQUIRED

## Repair Blocker

**Observed Source**: `publishing_portal/test/portal.test.mjs` uses a substring Account selector that now matches two buttons and a mock wildcard that does not match the pinned release URL. Hub Portal copy describes a release date filter although the library sorts by date.

**Expected Contract**: Target the exact Account button and match both legacy GET publication paths in the test fixture, including /versions/{version_id}. Describe search by title and scope, filtering by format and source, and sorting by release date. Distinguish existing Devstream and Slipstream snapshots from the Portal's capability to serve approved Excel and RDL uploads.

**Regression Test**: `publishing_portal/test/portal.test.mjs` — `preserves publisher Slipstream CSV entry, dataset publish route, Hub link, pinned publication and theme storage fallback`; the reader opens the pinned report and sees the approved data. The checking, empty, expired and sign-in regression cases must also pass.

**Return Evidence**: Return the exact selector, route pattern and revised copy. Codex will run npm.cmd --prefix publishing_portal test and the production build.

For this repair edit only `publishing_portal/test/portal.test.mjs` and `frontend/frontend/src/components/layout/platformHubData.js`. The scope below records the library files already changed for the repository validator.

## User Value

Readers can open Reports, scan the publications shared with them, and narrow the list by search and filters. Publishers can still enter the existing release flow.

## Readiness Evidence

**Frontend Readiness**: frontend_repair_only

The live loopback report contract test in `tests/test_publishing_portal_reports.py` verifies the signed-in list, report ordering, legacy inclusion and access checks.

## Required Context

For current context see the [active gate](../active/active_gate/README.md), [execution status](../active/status/project_execution_status.md), [authorization](../active/status/phase_authorization.json), [frontend guardrail](../active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) and [report contract](../active/contracts/publishing_portal_reports.md).

## Scope And Target Files

Edit `publishing_portal/src/main.jsx`, `publishing_portal/src/Library.jsx`, `publishing_portal/src/Publications.jsx` (library only, keep snapshot detail and publishing behavior), `publishing_portal/src/styles.css`, `publishing_portal/test/portal.test.mjs`, `publishing_portal/test/platform-browser.mjs` (library selector only if needed) and `frontend/frontend/src/components/layout/platformHubData.js` (Portal copy only).

**Required Change Coverage**: Library and app shell, Hub Portal copy and focused Portal test.
**Maximum Diff Lines**: 1200
**Inline Styles**: forbidden
**Async Mutation**: no
**Preserved Controls**: Account sign-in, sign-out, theme, mobile navigation, Hub link, existing publication routes and publisher-only Slipstream CSV entry remain available. Test: exercise publisher entry, signed-out Account entry, mobile navigation and a real publication link.

Disable all routing and imports for the demo report, fixtures, collections, featured report and Dashboard/Table/Print demo controls. Keep demo-only source files intact for the repository's target guard. Keep the landing at / and recognize existing /publications/{id} and /publications/{id}/versions/{id} paths. Point report titles at /publications/{id}. New asset details and download controls have their own assignment. Preserve the /publish?dataset= entry and its working form. Do not change backend, contracts, status, handoffs, protected files, unrelated Hub copy, credentials or live account state.

## Proven API Contract

GET /api/publishing/v1/reports, shared cookie, no body or parameters. Status 200, {reports: Report[]}. Report fields are schema_version (1), publication_id, version_id, publisher_actor_id, released_at (ISO UTC), title, scope_label, as_of (ISO date), source_app (devstream | slipstream | portal), has_snapshot (boolean), assets (array). Each asset holds asset_id and kind (excel | rdl), filename, media_type, byte_length and sha256. A report may have multiple formats. Empty response is {"reports":[]}. A representative item has title "Approved November ledger", scope_label "Two approved ledger entries", source_app "devstream", as_of "2026-11-30", released_at "2026-12-04T14:00:00+00:00", publisher_actor_id "dev", has_snapshot true and an Excel asset. Populate generated IDs and realistic digests in the focused tests. Error bodies have {code, error}. A 401 means the session is missing or expired. A network failure or 503 means the service is unavailable. Keep account actions on the existing shared session flow.

## Required UI States

Use Reports as the visible destination and landing heading. Show name, format, source, data as-of date and release date in a compact, readable layout. Search title and scope. Provide format and source filters, newest-first sorting plus a clearly labeled alternative, and an action to clear filters when no results match. Distinguish checking sign-in, signed out, report-list loading, empty, no matches, expired session and service error with a working retry. Maintain responsive light and dark views and visible keyboard focus.

## State Ownership

Treat the response as account-scoped server state. Cancel or ignore late responses after identity change, retry or unmount. Derive results from the response and active filters. Use consistent defaults and safe handling of unknown filter values. Keep search and filters through Back from a report if using URL state.

## Creative Latitude

Gemini owns visual hierarchy, component composition, responsive layout, typography, spacing, accessible interactions and final copy for this screen. Choose the structure that best supports scanning and opening reports while keeping the contract and preserved controls intact.

## Verification And Stop Point

Replace demo-focused assertions with focused tests of signed-in results and filters, no sample content, empty and offline states, mobile layout, and preserved controls. Use disposable fixtures or mocked API data. Run npm.cmd --prefix publishing_portal run build and npm.cmd --prefix publishing_portal test. Report changed files and actual command results to Codex. Check current local service ports without launching or changing the user's running services. Preserve final user browser acceptance.
