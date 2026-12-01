# Datastream Publishing Portal

This standalone React app is the Section 1 reader shell. The Library contains one working sample, **Monthly Operating Expenses**, plus two catalog-only placeholders. It works independently of the Hub, Devstream and backend services.

## Run locally

Use Node.js 22.12 or newer with npm. From this directory, run:

```sh
npm ci
npm run dev
```

Open the [Library](http://127.0.0.1:5174/) or the [sample report](http://127.0.0.1:5174/reports/monthly-operating-expenses). The server binds to loopback on port 5174. Stop it with Ctrl+C.

## Build and verify

```sh
npm run build
npm test
npm run preview
```

The build writes a static site to `dist/`. The tests start a temporary production preview on a free port and use installed Google Chrome. To use a different Chromium executable, set `CHROME_PATH` to its full path. The last command serves the production build at the Library URL above. Stop the dev server before starting that preview.

For static hosting, serve this app at the origin root and rewrite page requests such as `/reports/monthly-operating-expenses` to `/index.html`. Serve assets as files. Vite's dev and preview servers already support those direct links.

## Sample data and boundaries

The Library searches report titles, descriptions, collections and frequency. The report URL carries the selected month and mode, so a link to the [February table](http://127.0.0.1:5174/reports/monthly-operating-expenses?mode=table&period=2026-02) reopens that exact view. All six months use the June 30, 2026 snapshot. June's five cost centers total **$128,450 actual**, **$132,000 budget** and **$3,550 remaining**.

The local snapshot in `src/fixtures.js` supplies the report metadata, numeric rows and monthly totals. Dashboard, Table and Print read the selected month from that same snapshot. Print opens the browser's print dialog and uses a paper stylesheet.

Fulfillment Performance and Sales Pipeline Coverage provide searchable catalog metadata only. Live publication from Devstream, private releases, authentication, Hub launch, managed exports, refresh and delivery belong to later sections. The only stored preference is the browser theme.
