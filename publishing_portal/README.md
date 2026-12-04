# Datastream Publishing Portal

The Publishing Portal Library shows private reports shared with the signed-in account. The built-in **Monthly Operating Expenses** sample is available with the Portal alone.

For Hub sign-in and publishing from Devstream or Slipstream, use the [Datastream Windows launcher](../README.md#run-the-local-datastream-platform-on-windows). It starts the services together. Sign in at the Hub and open the Portal from its app card. The Reader Workspace keeps personal working notes and follow-ups in the browser profile. The Portal Library shows published table snapshots based on the account's View grants. See the [private snapshot contract](../project_docs/active/contracts/publishing_portal_table_snapshot.md) for release and version behavior.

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

Open the [Library](http://127.0.0.1:5174/) in two separate browser profiles. Use **Account** to sign in as `dev` in one and `user` in the other. Keep `127.0.0.1` in the address bar so each profile continues to use its own cookie for that host. Vite proxies session requests to the publishing service. Use Ctrl+C in both terminals when finished. Stop Vite before running `npm.cmd ci` again or switching to the production preview so Windows can release the esbuild executable.

If port 5174 is occupied, run `npm.cmd run dev -- --port 5176` with an available Portal port and use the URL Vite prints in both profiles. The publishing service still uses port 5175.

## Build and verify

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run preview
```

Run these commands from `publishing_portal`. The build writes a static site to `dist/`. The tests start a temporary preview on a free port, mock session responses and use installed Google Chrome. To use a different Chromium executable, set `CHROME_PATH` to its full path. The last command serves the production build at the Library URL above and proxies to the same local backend.

For static hosting, serve this app at the origin root and rewrite page requests such as `/reports/monthly-operating-expenses` to `/index.html`. Serve assets as files. Vite's dev and preview servers already support those direct links.

## Sample data and boundaries

The Library searches report titles, descriptions, collections and frequency. The report URL carries the selected month and mode, so a link to the [February table](http://127.0.0.1:5174/reports/monthly-operating-expenses?mode=table&period=2026-02) reopens that exact view. All six months use the June 30, 2026 snapshot. June's five cost centers total **$128,450 actual**, **$132,000 budget** and **$3,550 remaining**.

The local snapshot in `src/fixtures.js` supplies the report metadata, numeric rows and monthly totals. Dashboard, Table and Print read the selected month from that same snapshot. Print opens the browser's print dialog and uses a paper stylesheet.

Fulfillment Performance and Sales Pipeline Coverage provide sample catalog entries. Private table snapshots have direct current and version links. They appear under **Published reports** when the signed-in account has access. A publisher can select columns and an optional exact-match filter for a saved Devstream dataset or open a Slipstream CSV. Production sign-in, scheduled refresh and managed exports remain part of the roadmap.
