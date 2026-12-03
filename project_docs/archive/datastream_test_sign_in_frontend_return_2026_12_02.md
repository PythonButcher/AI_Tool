**Archived frontend handoff.** Engineering verification is complete. The assignment below is retained as a reference.

## Engineering return · December 2, 2026

Codex verified the returned implementation without application-code repairs. The provisioning CLI generated disposable accounts with private settings and test data outside the repository. Chrome used the real Vite proxy and Flask service in two separate contexts, with no intercepted session requests. Both accounts showed their server-assigned roles and survived refresh. Rejected login, sign-out, profile isolation, Library search and the sample report passed.

The existing publishing API, called through Vite with those same browser session cookies, accepted the developer's reviewed Devstream snapshot approval and release. It rejected the reader's approval and release attempts and granted the reader current and pinned access. The publisher had no View grant for that release. This part exercised the API directly. The snapshot was disposable.

The Windows [Publishing Portal README](../../publishing_portal/README.md) documents provisioning and both service commands. The production build, 12 Portal browser tests, 19 focused backend tests and repository validators passed. Test services stopped after the run. The user's browser decision remains in chat.

## Original assignment

Goal: Connect the Publishing Portal shell to Datastream test sign-in so a developer and a test user can sign in and sign out in separate browser sessions.

## User Value

The Portal displays the signed-in Datastream test account and its role. The two accounts can be exercised in different browser profiles.

## Readiness Evidence

**Frontend Readiness**: `backend_contract_ready`

`tests/test_devstream_portal_integration.py` verifies separate sessions, server-derived roles, invalid credentials, CSRF, revocation and sign-out.

## Required Context

Read `project_docs/active/active_gate/README.md`, `project_docs/active/status/project_execution_status.md`, `project_docs/active/status/phase_authorization.json`, `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md` and the test accounts section of `project_docs/active/contracts/publishing_portal_table_snapshot.md`. Backend evidence is in `publishing_portal/backend/test_accounts.py` and `backend/publishing_portal.py`.

## Scope And Target Files

- `publishing_portal/src/main.jsx`
- `publishing_portal/src/styles.css`
- `publishing_portal/vite.config.js`
- `publishing_portal/test/portal.test.mjs`

**Required Change Coverage**: all target files

**Maximum Diff Lines**: 450

**Inline Styles**: forbidden

**Async Mutation**: yes

**Preserved Controls**: Preserve theme switching, mobile navigation, library search and the fixture report. Test: `sample remains usable across sign-in` switches theme, searches and opens the fixture report through the new account state.

Keep this change within the Portal shell. Source-app actions, report rendering, backend services and real sign-in have separate ownership and verification.

## Proven API Contract

Configure the Portal's loopback development server to proxy `/api/publishing/v1` to `http://127.0.0.1:5175` with the local Host preserved or rewritten to `127.0.0.1:5175`. Request the API under the same browser origin. Use the signed cookie as supplied by the server.

All calls use `/api/publishing/v1/test-session`. No path or query parameters are required.

- `GET` takes no body. `200` returns the session object. `401 authentication_required` means signed out or expired. `404` from the service means local test sign-in is disabled. A transport error means service unavailable.
- `POST` requires JSON `{username: string, password: string}` and the header `X-Datastream-Test-Login: 1`. `200` returns the session object. `400 invalid_test_login`, `401 invalid_test_credentials`, and `403 test_login_forbidden` return safe errors.
- `DELETE` has no body and requires `X-Datastream-CSRF` from the current session. `204` has an empty body. Handle `401 authentication_required` as signed out. `403 csrf_required` prompts the user to refresh the session before retrying.

The session object's fields are `tenant_id: string`, `actor_id: string`, `can_publish: boolean` and `csrf_token: string`. Error JSON uses `error: string` and `code: string`. The CSRF token and password stay out of browser storage and logs. Accept current account state only from the API.

## Representative JSON Fixtures

- Session `200` with `{"tenant_id":"datastream-test","actor_id":"dev","can_publish":true,"csrf_token":"dev-example"}`. For the reader, use `"actor_id":"user"`, `"can_publish":false` and `"csrf_token":"user-example"`.
- Sign-out `204` with zero bytes.
- Invalid request `400` with `{"error":"Provide a test username and password.","code":"invalid_test_login"}`.
- Signed out `401` with `{"error":"A verified identity is required.","code":"authentication_required"}`. Rejected login `401` with `{"error":"Test credentials were rejected.","code":"invalid_test_credentials"}`.
- Forbidden request `403` with `{"error":"Test sign-in requires a local Datastream request.","code":"test_login_forbidden"}`. Rejected write `403` with `{"error":"Refresh your session and try again.","code":"csrf_required"}`.

## Required UI States

Use an accessible account control with a username and password form when signed out, pending feedback during a request and the returned username and role plus a sign-out action when signed in. Make service errors recoverable with a user-triggered retry. The sample content stays usable when the service is absent. Retain the current URL and focus behavior after navigation and form errors. Keep session state in the shell for the current browser context and keep only ephemeral credentials in the form.

## Async Mutation Acceptance

**In-Flight Navigation**: Preserve the new location when the active session request resolves. Test: `navigation during sign-in preserves the selected route` delays sign-in, navigates and checks the route plus the returned account.

**Concurrent Edits**: Disable additional account mutations while one is pending. Test: `sign-in and sign-out cannot overlap` verifies that pending actions send one request and the next action uses the current CSRF token.

**Failure Retry**: Show a safe error and allow explicit retry. Test: `failed sign-in allows an explicit retry` checks request count and restored inputs after a failure.

**Conflict Or Duplicate**: Ignore duplicate submission while waiting. Test: `double submit issues one login request` triggers submit twice and checks only one request was sent.

**Identity And Unmount**: Clean up pending requests on unmount and ignore stale responses after session replacement. Test: `late session responses cannot replace current identity` verifies a delayed session lookup cannot replace the actor returned by sign-in.

## Verification And Stop Point

Run `npm --prefix publishing_portal test`, `npm --prefix publishing_portal run build`, `git diff --check` and `git diff --name-only`. Return changed files, results and any contract issue to Codex. Browser acceptance belongs to the user.
