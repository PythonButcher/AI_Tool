# Admin Portal and launch checks 6–10

## Getting in

Start the normal Windows Hub with `Launch-Datastream.cmd`. At
[localhost:3000](http://localhost:3000/) sign in as `admin` and open **Admin Portal**.
The signed-in bookmark is [/?app=admin](http://localhost:3000/?app=admin).
Use **Datastream Hub** to return. Staging uses the same card on
[localhost:13000](http://localhost:13000/) after [staging setup](README.md).
Keep a consistent hostname across the Hub and Portal. Use separate browser
profiles for simultaneous sessions.

| Identity | Devstream and developer tools | Publish by default | Reader apps | Administration |
| --- | --- | --- | --- | --- |
| admin | Yes | Yes, as admin | Yes | Yes |
| dev | Yes | Yes, as dev | Yes | No |
| user | No | No | Yes | No |
| Signed out | No | No | No | No |

Reader apps include Slipstream and Publishing Portal, plus Context Ledger when
configured. Companion availability depends on the installation. Context Ledger
still uses its own demo identity. Staging excludes the companion services, live
database and AI routes. A publisher needs a View grant to read a report. The
administrator cannot read another account's private reports, publish over them
or withdraw them on the strength of the role.

### Private credentials and recovery

The default desktop directory is `%LOCALAPPDATA%\Datastream\PublishingPortal`.
Open the files privately as the Windows user who owns the profile. Do not paste
their contents into chat, issues, screenshots or logs.

- Fresh desktop setup writes the three generated passwords to
  `test-account-passwords.txt`. Fresh staging or console initialization prints
  them once in the operator's terminal. Store them privately.
- Starting an existing two-account desktop profile adds the administrator and
  writes just its new credential to `test-accounts.admin.txt`. The original
  password file remains unchanged. Staging uses `staging-accounts.admin.txt`
  beside `staging-accounts.json`. The upgrade marker prevents later startup
  from recreating the account. A pre-existing unmarked identity named admin
  is never automatically promoted. Review a collision offline.
- If the password is lost, stop the launcher with `Launch-Datastream.cmd --stop`
  or stop staging and all writers. Securely back up the profile first. Run
  the following from the checkout in the application's Python environment.
  Use the staging settings path instead for staging.

```powershell
$settings = Join-Path $env:LOCALAPPDATA 'Datastream\PublishingPortal\test-accounts.json'
python -m backend.publishing_portal --settings $settings reset-admin-password
```

Read the new password in `test-accounts.admin-reset.txt` or
`staging-accounts.admin-reset.txt` beside the settings file. Move it to private
credential storage. Recovery refuses to overwrite an existing reset file.
The old admin password and proof stop working. Other accounts keep their
credentials. Restart and sign in again. For an intentionally removed or
disabled administrator, recover only from an authorized, known-good profile
backup. Never delete the settings or remove the migration marker to force
provisioning. If startup finds an unexpected upgrade credential file, preserve
it and review the stopped profile before retrying.

## Manual walkthrough for a disposable profile

1. Open **Accounts**. Check the three roles and last successful sign-ins.
   Disable a signed-in test reader. Its next protected request should fail.
   Re-enable it and sign in again. The last administrator is protected.
2. Open **Permissions**. Suspend dev publishing. From another profile open
   Devstream as dev, reopen a saved dataset and try to publish. The server
   refuses the release. Restore publishing and refresh the developer session.
3. Open **Security** and filter by dev. Expand an account change to see the
   actor, target, setting, outcome, time and request ID. Try a wrong password
   in a separate profile and refresh to see the failed sign-in.
4. In **Activity logs**, filter by service, account, result, time or exact
   action. Search also matches safe error codes. Expand a failure and choose
   **Related events** to follow the same request across services.
5. In **Monitoring**, refresh the probes. On a disposable setup with the
   publishing service stopped the publishing check should show unavailable.
   Restart it and refresh. Return to the Hub and sign out.

### Enforcement, diagnostics and storage

The local session stays under `/api/publishing/v1`. Staging keeps the
port-specific cookie under `/api`. The Hub handles local account and admin
requests even if Publishing is offline. The signed cookie binds the actor,
tenant, credential proof, session version and four-hour expiry. Effective
permissions are reread on each protected request. An account status change
increments its session version. The server checks the CSRF token on cookie
writes to administration and publishing routes. Staging also accepts the
existing exact same-origin Origin on ordinary Devstream forms.

Under `/api/publishing/v1/admin`, GET `/accounts`, `/events` and `/monitoring`
return tenant-scoped JSON. POST `/accounts/{actor}` accepts one boolean field,
`enabled` or, only for dev, `can_publish`. Use the session response's
`csrf_token` as `X-Datastream-CSRF`. Changing admin privileges is unavailable.
Unauthenticated API clients receive 401 and signed-in non-admins receive 403.
The public SPA shell may load for any bookmark. It removes unauthorized admin
routes and never requests admin data for those identities. The Hub checks
administrator sessions on focus, page show, cross-tab sign-in changes, expiry,
API refusal and a 15-second interval.

The trusted local desktop API still accepts requests without a Hub cookie for
legacy operations such as `/api/upload`, `/api/datahub/*`, `/api/analytics/*`,
`/api/export` and `/api/decision/*`. Disabling an account blocks its session and
protected services. It cannot revoke direct access to those desktop routes or
external companion identities. Deploying a general API authorization layer
requires a separate change. Keep the desktop and staging private and run
one tenant per process and storage directory.

Account state lives in the existing private JSON file, updated by same-directory
replacement. Recent activity and last sign-in live in `test-accounts.audit.db`
or `staging-accounts.audit.db` alongside it. The newest 5,000 events are retained
per file, 40 per page. Last successful sign-in is stored separately per account.
Use the returned `before` cursor for older events. Filters are `q`, `since`
(ISO time), `account`, `service`, `action`, `result`, `request_id` and
`security=1`. Records contain request metadata, never bodies, raw URLs, free-text
exceptions or credential proofs. Unknown login names are omitted. Internal
publishing calls carry an authenticated request ID. Responses expose
`X-Request-ID`. Durations are elapsed milliseconds. Monitoring uses up to
100 recent events per service, counts HTTP 400 and above and shows the latest
probe time separately. Missing ports, probe failures and checks older than
60 seconds are distinguished from a successful check.

Use the [offline staging backup procedure](README.md#offline-backup-and-recovery)
for the account file, audit database and withdrawal receipts in releases.db.
On desktop, stop all writers and back up the entire private profile together
with the existing Devstream data. Preserve credentials separately and restrict
access to all copies. Restoring old settings also restores the old rights and
session versions. Review them before starting. Settings and the audit database
are separate files. A crash between replacement and audit commit can leave a
missing event. Ordinary request logging is best effort if audit storage fails.
MFA belongs at sign-in before issuing a session, individual session revocation
needs server-side session tracking, and sign-in alerts need a configured delivery
channel and policy. None of these is enabled.

## Workload drill

The [opt-in drill](../tests/launch_checks/workload.py) is separate from the
release command. Install `psutil==7.0.0` in the test environment alongside
the release requirements. Use a private machine with no other local users.
The optional PostgreSQL step creates a temporary cluster with loopback trust,
a fresh database and a read-only fixture role. It uses its own free port,
stops the cluster and discards only the temporary directory. Omit the argument
to run just the spreadsheet and concurrent HTTP checks.

```powershell
python -m tests.launch_checks.workload --pg-bin "C:\Program Files\PostgreSQL\17\bin"
```

The existing Flask request cap is 100 MiB including multipart overhead. The
old upload path accepted both 50,000 and 50,001 Excel rows, returning all rows
in JSON. The 50,000-row baseline took 2.50 seconds and peaked at 288.6 MiB.
Excel now caps uploaded bytes and expanded XLSX content at 32 MiB. The selected
sheet must have at most 50,000 data rows and 1,000,000 cells. These use the
PostgreSQL snapshot budgets as conservative bounds. Archive size is checked
before parsing. Sheet shape is checked after parsing and before registration.
CSV and JSON retain the existing request cap. These checks do not impose a
hard memory budget on a parser.

Existing PostgreSQL budgets are 12 tables, 100 columns per table, 50,000 rows,
1,000,000 cells and 32 MiB of snapshots in total. Discovery caps readable
columns at 10,000. Connection, statement and lock timeouts are 5, 15 and 3
seconds respectively. Multi-table Power Query is outside the drill.

Measured on Windows build 26300, Python 3.11.4, PostgreSQL 17, 16 logical
CPUs and 47.7 GiB RAM. The drill samples the Python process RSS every 20 ms,
including the client and API in that process. PostgreSQL server memory is
excluded. At most four concurrent clients are used. Each step checks a
1,536 MiB or 60-second stop threshold before proceeding. The measurements
apply only to the tested shapes, request mix and machine.

| Synthetic case | HTTP | Elapsed | Peak RSS |
| --- | --- | ---: | ---: |
| XLSX 50,000 × 2, 563,236 bytes | 200 | 2.39 s | 280.6 MiB |
| XLSX 50,001 × 2, 563,253 bytes | 413 | 2.20 s | 281.5 MiB |
| PostgreSQL 50,000 × 1, 889,005 snapshot bytes | 201 | 0.55 s | 154.3 MiB |
| PostgreSQL 50,001 × 1 | 422 | 0.28 s | 145.8 MiB |
| PostgreSQL exclusive lock | 502 | 3.11 s | 137.8 MiB |
| PostgreSQL recovery, one row | 201 | 0.14 s | 147.8 MiB |
| 12 catalog reads, 4 workers including sign-ins | Six 200 and six 403 | 0.30 s | 276.5 MiB |

Rejections preserved the registered dataset IDs and managed files. Previous
saved work reopened and the next valid upload and import succeeded. The first
known row rejection is 50,001 for both. This drill did not saturate the
PostgreSQL byte, column, cell, table or discovery limits, force connection
or statement timeouts, load multi-table models, or measure concurrent imports.
The [withdrawal contract](../project_docs/active/contracts/publishing_portal_reports.md#withdraw-a-release)
and [offline chat evidence](../project_docs/active/contracts/ai_chat_model_routing.md#offline-verification-and-data-boundary)
describe the other drills.

## Batch 2 verification

Starting revision `9cf9cbcf29eb81bc3dcb14d03840d4b79e54597e` had one
untracked input, the batch 2 assignment. The original 21-test baseline had 18
passes. Three tests failed because Flask interpreted the fixture's site name
as an unrelated editable Python package named api. The site now uses its own
module for Flask package discovery. The final baseline passed 35 tests.
The additional backend run passed 89 tests. Both React runs passed, with
52 tests for the Hub, administration, application and publishing dialog and
30 for Analytics and Data Hub. The final release command passed 44 Python
checks, both production builds and three HTTP drills in 377.1 seconds.
Counts overlap. Staging served on 13000 and 15174. The temporary desktop
probe used 54417 for the Hub, 54418 for the Portal, 54419 for Publishing
and 54420 for Devstream. The staging copy took 1.046 seconds, with fresh
startup and validation complete after 8.953 seconds. The restored 5,455-byte
workbook matched the original. The local launcher probe excluded external
companions and used no staging settings. Browser and companion acceptance
remain with the user.

### Reproduction commands

Run from the repo root with the [release prerequisites](README.md). Use a
clean disposable checkout containing the proposed changes for the release
command. The original runs used a temporary source export of the starting
revision with each proposed implementation and test file copied over it.
Only documentation changed after the final export. No developer npm tree
is replaced by the disposable build.

```powershell
python -m pytest -q tests/test_datastream_local.py tests/test_devstream_portal_integration.py tests/launch_checks
$env:PYTHON_DOTENV_DISABLED='1'
$env:OPENAI_API_KEY='disabled'
$env:GEMINI_API_KEY='disabled'
python -m pytest -q tests/test_devstream_report_publishing.py tests/test_publishing_portal_reports.py tests/test_publishing_portal_snapshots.py tests/test_chat_model_router.py tests/test_decision_chat_service.py tests/test_analytics_query.py --tb=short
$env:CI="true"
npm --prefix frontend/frontend test -- --watchAll=false --runInBand --testTimeout=45000 --silent --runTestsByPath src/components/layout/AdminPortal.test.jsx src/components/layout/PlatformHub.test.jsx src/App.test.jsx src/features/publishing/ReportPublishDialog.test.jsx
npm --prefix frontend/frontend test -- --watchAll=false --runInBand --testTimeout=45000 --silent --runTestsByPath src/features/analytics/AnalyticsShell.test.jsx src/features/database/DataHubWindow.test.jsx
python -m tests.launch_checks.workload --pg-bin "C:\Program Files\PostgreSQL\17\bin"
python -m pytest -q -s tests/launch_checks/test_admin.py --tb=short
python .codex/hooks/agent_harness_check.py
git diff --check
# In the disposable checkout
python -m launch_readiness.release
```

### Evidence by task

| Task | Verification |
| --- | --- |
| 6 | Fresh and migrated profiles, repeated startup, reset and stale credentials, independent user sessions, anonymous 401, non-admin 403, foreign tenant denial, account switch and direct admin bookmark. Both publishers saved and reopened data and released under their own names. |
| 7 | Two versions with distinct workbook attachments and an approved snapshot worked before withdrawal. A stale request returned 409. Readers, non-owners, anonymous and foreign requests failed. The current version and both pins returned 404 for report, snapshot and attachment reads after withdrawal, retry and restart. Another release remained readable. |
| 8 | The opt-in drill above covers both row boundaries, a real blocked PostgreSQL read, concurrent access, catalog integrity, reopening and recovery. |
| 9 | The last admin stayed enabled. Re-enabling a developer required fresh sign-in. Suspension blocked direct and producer publishing and preserved normal workspace access. Recovery restored the suspension and its audit history. The Hub health probe moved from unavailable to healthy. Credential, report, row and prompt markers were absent from the inspected admin responses, logs and public errors. |
| 10 | Six local answers, a real governance block, invalid routing, missing credentials, successful and contradictory commentary, an SDK timeout and service failure ran offline. See the linked routing contract for counts and bounds. |

One synthetic release against a missing publication produced this trace.
Searching by the same request ID returned both events. Durations include
the Portal round trip on the Devstream side.

| Request ID | Service | Action | HTTP | Safe code | Duration |
| --- | --- | --- | --- | --- | ---: |
| `55181ccd5100462a96982410298fb2f5` | Devstream | release | 404 | release_not_found | 62 ms |
| `55181ccd5100462a96982410298fb2f5` | Publishing Portal | release_report | 404 | release_not_found | 15 ms |

### Files by task

The assignment, launcher command file, companion repositories, phase records,
Power Query paths and all GEMINI.md files remain unchanged.

| Task | File |
| --- | --- |
| 6 | [`backend/analytics/query.py`](../backend/analytics/query.py) |
| 6, 9 | [`backend/datastream_accounts.py`](../backend/datastream_accounts.py) |
| 6, 9 | [`backend/datastream_admin.py`](../backend/datastream_admin.py) |
| 6 | [`backend/datastream_desktop.py`](../backend/datastream_desktop.py) |
| 6, 9 | [`backend/datastream_local.py`](../backend/datastream_local.py) |
| 6, 9 | [`backend/devstream_reports.py`](../backend/devstream_reports.py) |
| 6, 9 | [`backend/publishing_portal.py`](../backend/publishing_portal.py) |
| 9, 10 | [`backend/routes/decision_chat.py`](../backend/routes/decision_chat.py) |
| 8, 9 | [`backend/routes/upload.py`](../backend/routes/upload.py) |
| 10 | [`backend/services/chat_model_router.py`](../backend/services/chat_model_router.py) |
| 9 | [`frontend/frontend/src/components/layout/AdminPortal.css`](../frontend/frontend/src/components/layout/AdminPortal.css) |
| 9 | [`frontend/frontend/src/components/layout/AdminPortal.jsx`](../frontend/frontend/src/components/layout/AdminPortal.jsx) |
| 6, 9 | [`frontend/frontend/src/components/layout/AdminPortal.test.jsx`](../frontend/frontend/src/components/layout/AdminPortal.test.jsx) |
| 6, 9 | [`frontend/frontend/src/components/layout/DatastreamAccount.jsx`](../frontend/frontend/src/components/layout/DatastreamAccount.jsx) |
| 6 | [`frontend/frontend/src/components/layout/PlatformHub.jsx`](../frontend/frontend/src/components/layout/PlatformHub.jsx) |
| 6 | [`frontend/frontend/src/components/layout/PlatformShell.jsx`](../frontend/frontend/src/components/layout/PlatformShell.jsx) |
| 6 | [`frontend/frontend/src/components/layout/platformHubData.js`](../frontend/frontend/src/components/layout/platformHubData.js) |
| 6 | [`frontend/frontend/src/features/analytics/AnalyticsShell.jsx`](../frontend/frontend/src/features/analytics/AnalyticsShell.jsx) |
| 6 | [`frontend/frontend/src/features/database/DataHubWindow.jsx`](../frontend/frontend/src/features/database/DataHubWindow.jsx) |
| 6 | [`frontend/frontend/src/features/publishing/ReportPublishDialog.jsx`](../frontend/frontend/src/features/publishing/ReportPublishDialog.jsx) |
| 6, 9 | [`frontend/frontend/src/hubIdentity.cjs`](../frontend/frontend/src/hubIdentity.cjs) |
| 6–10 | [`launch_readiness/README.md`](../launch_readiness/README.md) |
| 6–10 | [`launch_readiness/admin.md`](../launch_readiness/admin.md) |
| 6, 9 | [`launch_readiness/staging.py`](../launch_readiness/staging.py) |
| 9 | [`launch_readiness/storage.py`](../launch_readiness/storage.py) |
| 10 | [`project_docs/active/contracts/ai_chat_model_routing.md`](../project_docs/active/contracts/ai_chat_model_routing.md) |
| 7 | [`project_docs/active/contracts/publishing_portal_reports.md`](../project_docs/active/contracts/publishing_portal_reports.md) |
| 6, 7 | [`publishing_portal/backend/api.py`](../publishing_portal/backend/api.py) |
| 7 | [`publishing_portal/backend/snapshots.py`](../publishing_portal/backend/snapshots.py) |
| 6, 9 | [`publishing_portal/backend/test_accounts.py`](../publishing_portal/backend/test_accounts.py) |
| 6 | [`publishing_portal/src/Publications.jsx`](../publishing_portal/src/Publications.jsx) |
| 6, 9 | [`tests/launch_checks/local_http.py`](../tests/launch_checks/local_http.py) |
| 6, 9 | [`tests/launch_checks/smoke.py`](../tests/launch_checks/smoke.py) |
| 6–9 | [`tests/launch_checks/support.py`](../tests/launch_checks/support.py) |
| 6, 9 | [`tests/launch_checks/test_admin.py`](../tests/launch_checks/test_admin.py) |
| 10 | [`tests/launch_checks/test_chat_offline.py`](../tests/launch_checks/test_chat_offline.py) |
| 7 | [`tests/launch_checks/test_withdrawal.py`](../tests/launch_checks/test_withdrawal.py) |
| 8 | [`tests/launch_checks/workload.py`](../tests/launch_checks/workload.py) |
