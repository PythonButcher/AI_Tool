# Datastream launch checks

Use a **disposable checkout** and synthetic data. This package runs private HTTP on
loopback with test identities. Leave `Launch-Datastream.cmd` and its profile for
ordinary desktop use. The smoke tests never open a browser. Browser acceptance
stays with the user.

See [Admin Portal and batch 2 checks](admin.md) for desktop credentials,
account recovery, activity history, permissions, workload limits and offline AI checks.

## Release command

Install Python 3.11, Node 22.19 with npm 10 and Git. Run these PowerShell commands
at the root of a fresh checkout. Use a checkout without local environment files.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r launch_readiness/requirements.txt
python -m launch_readiness.release
```

The last line is the [CI command](../.github/workflows/launch-readiness.yml).
It runs the launcher, platform integration, report, access and known-answer tests,
installs both locked npm trees, builds both sites and runs the HTTP drills. Run it
with ports 13000 and 15174 free. The desktop compatibility probe chooses separate
free ports. A failed subprocess stops the command and returns its exit code.
The Windows job covers the launcher's named-event tests. No companion checkouts,
desktop launch, database server, browser, AI keys or cloud account are needed.
Legacy provider imports receive inert strings in disposable processes. Staging
excludes provider routes. CRA lint warnings remain visible and nonfatal.

The build runs `npm ci` in `frontend/frontend` and `publishing_portal`, replacing
their dependency trees. Use a separate checkout from a running desktop session.
The Hub output is `frontend/frontend/build`, the Portal output is
`publishing_portal/dist`. To build alone or choose another port pair, run
`python -m launch_readiness.build --hub 13000 --portal 15174`. Rebuild to change
ports so the links and `build/staging-ports.json` agree.

## Start and stop staging

After building, provision fresh accounts once in a private directory outside
the repository and web roots. Keep the printed passwords in private temporary
storage. Do not add them, the account file, data or backups to Git.

```powershell
$drill = Join-Path ([IO.Path]::GetTempPath()) ("datastream-" + [guid]::NewGuid())
$data = Join-Path $drill 'instance'
New-Item -ItemType Directory -Path $data -Force | Out-Null
python -m backend.publishing_portal --settings (Join-Path $data 'staging-accounts.json') init-test-accounts
python -m launch_readiness.staging --data $data
```

Keep the same hostname for both sites. Stop both listeners with Ctrl+C.
Repeat the last command with the same absolute path for a restart. A supervisor
can use `--stop-on-eof` and close the child's stdin to stop it.

| Service | Default URL | Ready when GET returns 200 |
| --- | --- | --- |
| Hub and Devstream | http://localhost:13000/ and /?app=devstream | /ready |
| Devstream API | http://localhost:13000/api/datahub/datasets | /api/ready |
| Portal | http://localhost:15174/ | /ready |
| Publishing API | http://localhost:15174/api/publishing/v1/reports | /api/publishing/v1/ready |

Both sockets bind to 127.0.0.1. The Hub uses the same-origin API base `.` and
forwards publishing requests to the same Flask app as the Portal. Devstream
report preparation stays on the Hub. The Portal handles direct publication
links and version links. The services share no externally listening backend port.

Use one process, account file and storage directory per tenant. The catalog and
working data have process scope. Startup binds a new directory to the configured
test tenant and rejects mixed tenants, per-dataset reassignment and a changed
tenant. Verified `dev` and `admin` sessions can use the enabled Devstream routes.
Use separate profiles for each account. Staging uses a port-specific cookie
on /api. Supply the returned X-Datastream-CSRF token for API writes. Ordinary
Hub forms may use their exact same-origin Origin header. Publishing keeps its
own token requirement. A View grant is required to read a report, including
for the publisher. The local launcher retains its trusted desktop API and
original test cookie.

Staging covers managed uploads, single-table Refine, saved work, relationships,
analysis, exports and private publishing. For a saved result use
`GET /api/export?dataset_id=<saved-id>&format=csv`. Omitting the ID exports
the current publisher's legacy cleaned data. External path registration,
live database connections, provider calls, ML and workflow routes are outside
this staging surface. Keep this test server private.

Slipstream would need its own checkout, frontend on 5173, API on 8000,
shared loopback session routing and a matching Hub link. Context Ledger needs
its separate checkout, uv and pnpm, frontend on 5273 and API proxy to 8273.
Its local demo uses fixture identity. Neither companion is started here.
Hosted identity, private deployment configuration and durable companion storage
remain separate dependencies. See [Windows startup](../project_docs/active/datastream_windows_startup.md).

## Offline backup and recovery

Stop staging and all other writers. Keep the root and backup directory private,
writable by the operator and on a filesystem supporting SQLite locks. Allow
space for two more copies. The utility refuses overlapping directories,
nonempty destinations, live staging locks and external source paths.
After an abnormal stop, confirm the owning process has exited before removing
its stale `.in-use` marker. Use a new destination after an interrupted copy.

| Durable input | Contents |
| --- | --- |
| catalog.db | Data Hub sources, saved definitions, versions, workspace and activation mappings, relationships, objects, semantic metadata and lineage |
| managed/ | Original upload bytes and derived or imported table snapshots referenced by managed storage keys |
| approvals.db | Approved manifest bytes, publisher, tenant, review digest and any approval expiry |
| releases.db | Publication heads, withdrawal receipts, versions, snapshot content, grants, replay records, report packages, metadata and original attachment blobs |
| staging-accounts.json and tenant.txt | Test credential digests, session and review secret, actor roles, enabled state, session versions, publishing rights and tenant binding. Retain the matching passwords separately. |
| staging-accounts.audit.db | Recent request events and last successful sign-ins, when present |

With the service stopped, run these commands from the same shell.

```powershell
$backup = Join-Path $drill 'backup'
$restored = Join-Path $drill 'restored'
python -m launch_readiness.storage backup $data $backup
python -m launch_readiness.storage restore $backup $restored
python -m launch_readiness.staging --data $restored
```

SQLite backup includes committed journal contents. Each copy checks database
integrity and each managed file's recorded fingerprint. Restore rewrites the
catalog's absolute paths to the new managed directory. Use the same application
revision and built ports. Only the restored directory and builds are required.
No original source server is needed. Pending review sessions, process memory,
browser notes, desktop files, external files and disabled ML/workflow storage
are outside this drill. Preserve the original until validation succeeds.

## Focused checks

| Command | Evidence |
| --- | --- |
| `python -m pytest -q tests/launch_checks/test_access.py` | Two private catalogs, two tenants sharing a release store, same-tenant denied reader, current and pinned revocation |
| `python -m pytest -q tests/launch_checks/test_answers.py` | Mixed text IDs preserve 00007. Filtering out the zero amount retains three rows, a null memo and ISO dates. 12.50 + 2.25 = 14.75 and 8.75 gives 23.50. The separate join has East 1250 + 1250 + 300 = 2800 cents and West 875, total 3675. |
| `python -m pytest -q -s tests/launch_checks/smoke.py` | Built HTML and JS, readiness, bad configuration, same-storage restart, offline copy, deletion of temporary original, restore timing, model, approval, release, grants and download |
| `python -m pytest -q -s tests/launch_checks/local_http.py` | Actual local launcher with temporary backend, generated accounts, Hub, Devstream and proxied Portal requests, without browser or companions |

The last two checks require the build and installed npm dependencies. For a
failure-propagation drill in a throwaway checkout, add a test containing
`assert False` in `tests/launch_checks/test_forced_failure.py` and run the
release command. Expect exit 1 before npm. Discard that test with the checkout.
