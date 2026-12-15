# Datastream Publishing Portal

The Publishing Portal opens to **Reports**, the list of private publications shared with the signed-in account. Search report names and scope, filter by format and source, or sort by release date.

For Hub sign-in and table snapshot publishing from Devstream or Slipstream, use the [Datastream Windows launcher](../Launch-Datastream.cmd). It starts the services together. Sign in at the Hub and open the Portal from its app card. The Reader Workspace keeps personal working notes and follow-ups in the browser profile. See the [private snapshot contract](../project_docs/active/contracts/publishing_portal_table_snapshot.md) for the snapshot publishing flow.

The [private reports contract](../project_docs/active/contracts/publishing_portal_reports.md) covers workbook and RDL intake and file delivery. From the repository root, run `python -m pytest -q tests/test_publishing_portal_reports.py` with loopback networking available to verify the API using real files and disposable publisher and reader accounts. Restart the publishing service after updating its backend code so it loads the report routes.

## Run the Portal separately on Windows

Use Node.js 22.12 or newer with npm and a Python environment with the repository's backend dependencies installed from `requirements.txt`. Open two PowerShell terminals in the repository root.

### Terminal 1 · Publishing service

For first-time setup, create private settings and generate both test credentials. The CLI requires a new settings file and refuses to overwrite an existing one.

```powershell
$portalData = Join-Path $env:LOCALAPPDATA 'Datastream\PublishingPortal'
New-Item -ItemType Directory -Force -Path $portalData | Out-Null
python -m backend.publishing_portal --settings (Join-Path $portalData 'test-accounts.json') init-test-accounts
```

The command prints the passwords once. Save `dev` (Publisher) and `user` (Reader) as separate entries in a private password manager. Keep the settings, approval and release files in your user profile outside the repository and any web root. Keep the generated credentials out of Git, chat and shared logs.

Start the backend with the same settings file on each run. Its default address is `127.0.0.1:5175`.

```powershell
$portalData = Join-Path $env:LOCALAPPDATA 'Datastream\PublishingPortal'
python -m backend.publishing_portal --settings (Join-Path $portalData 'test-accounts.json') serve --approvals (Join-Path $portalData 'approvals.db') --releases (Join-Path $portalData 'releases.db')
```

### Terminal 2 · Portal

```powershell
Set-Location publishing_portal
npm.cmd ci
npm.cmd run dev
```

Open [Reports](http://127.0.0.1:5174/) in two separate browser profiles. Use **Account** to sign in as `dev` in one and `user` in the other. Keep `127.0.0.1` in the address bar so each profile continues to use its own cookie for that host. Vite proxies session requests to the publishing service. Use Ctrl+C in both terminals when finished. Stop Vite before running `npm.cmd ci` again or switching to the production preview so Windows can release the esbuild executable.

If port 5174 is occupied, run `npm.cmd run dev -- --port 5176` with an available Portal port and use the URL Vite prints in both profiles. The publishing service still uses port 5175.

## Build and verify

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run preview
```

Run these commands from `publishing_portal`. The build writes a static site to `dist/`. The tests start a temporary preview on a free port, mock service responses and use installed Google Chrome. To use a different Chromium executable, set `CHROME_PATH` to its full path. The last command serves the production build at the Reports URL above and proxies to the same local backend.

For static hosting, serve this app at the origin root and rewrite page requests such as `/publications/{publication_id}/versions/{version_id}` to `/index.html`. Serve built static assets as files and proxy the publishing API to the Portal service. Vite's dev and preview servers already support those direct links.

## Report formats

Reports can contain a typed table snapshot, an approved Excel workbook, or an SSRS 2016 RDL definition. A release may include a snapshot alongside its files. Workbook previews cover supported worksheet cells, and downloads contain the approved original file. RDL definitions are available for inspection and download. They require a compatible Reporting Services environment for rendering or execution.

Use the stable report link to open the current release or a pinned link to open a particular version. The Portal verifies your account's access each time it opens a report or serves a file.
