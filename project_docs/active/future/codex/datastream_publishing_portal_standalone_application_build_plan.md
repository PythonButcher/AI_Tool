# Datastream Publishing Portal build plan

Deferred plan · November 30, 2026

**Build an enterprise-grade, state-of-the-art successor to SQL Server Reporting Services (SSRS) for Datastream.** The portal should earn replacement on core reporting jobs through parameterized reports, precise pagination, dependable PDF and Excel exports, managed access, and scheduled delivery. Go further by letting readers move between Dashboard, Table, and Print on the same report release, compare results, and trace important figures to permitted contributing data and source evidence. Use SSRS as a capability benchmark. Assess legacy report migration against real workloads before promising RDL compatibility. [Microsoft Reporting Services overview](https://learn.microsoft.com/en-us/sql/reporting-services) · [Report parameters](https://learn.microsoft.com/en-us/sql/reporting-services/report-design/report-parameters-report-builder-and-report-designer) · [Subscriptions and delivery](https://learn.microsoft.com/en-us/sql/reporting-services/subscriptions/subscriptions-and-delivery-reporting-services)

Build the portal as a standalone sibling app in `publishing_portal/` within this repository. Give it its own deployable frontend, backend, database and private file storage as their sections come into scope. Datastream Hub is the entry point. Devstream owns authoring, source connections, analysis and refresh execution. The portal owns the reader experience, catalog, releases, grants and rendered outputs. Connect the apps through a versioned service contract. The portal should open directly and serve an authorized snapshot after Devstream closes.

The build has three sections. Start each through the repository's single active gate with explicit user authorization. The [Astra start prompt](#astra-start-prompt) covers Section 1 only.

## 1. Build the Datastream-themed portal shell

**Outcome.** A user can run the standalone portal locally and use the main reporting experience with realistic sample content. Establish the UI structure and visual direction before building publishing services.

### First assignment

- Create a runnable, independently buildable frontend under `publishing_portal/` with a short README covering local start, build and verification commands. Keep the initial implementation within that app boundary.
- Build a **Library** as the landing page and a report detail page with a stable local route. Show a small fixture catalog with a working search or filter. A direct report link and page refresh should resolve the same fixture when served with SPA routing. Provide a readable missing-report state.
- Build one believable sample report, such as Monthly Operating Expenses. Use the same fixture values, filters and as-of date across its summary or chart in **Dashboard**, typed rows and a total in **Table**, and a simple print-oriented layout in **Print**. Mode controls with real fixture behavior should work by keyboard. A small sample is enough to establish the interaction and visual standard.
- Show useful loading, empty and unavailable states where the shell needs them. Features that need a backend may appear as clearly labeled, disabled or informational placeholders. Fake publishing, permissions, refresh, exports and delivery would misrepresent the shell's capabilities. Add no platform integration, live data, production auth, service persistence, or report engine in this assignment.

### Datastream theme

Use the Hub and Devstream as the visual source of truth. Carry over light and dark tokens, the blue accent, typography, spacing, surface hierarchy, borders, control states and chart styling. Reuse or mirror only the needed design tokens so the portal can run independently. Theme selection should work when someone opens the portal directly. Use the platform's dark default and light option, and keep switching usable when browser storage is unavailable. Use a responsive layout and clear keyboard focus, labeled controls and readable chart and table text. Print can use paper-friendly colors while preserving Datastream's type hierarchy. [Platform theme tokens](../../../../frontend/frontend/src/index.css) · [Theme provider](../../../../frontend/frontend/src/context/ThemeContext.jsx) · [Hub styling](../../../../frontend/frontend/src/components/layout/PlatformHub.css)

### Acceptance and return

Run the portal production build and focused checks for Library-to-report navigation, mode switching and the missing-report state. Review light and dark themes, desktop and narrow widths, keyboard focus, and sample totals across report views. Record any visual checks still pending for the user. Codex may own this UI assignment when the user explicitly authorizes it in the start prompt. Return changed paths, run commands, verification results, and the placeholders that remain. The user owns browser acceptance in chat. Section 2 requires its own start instruction.

### Astra start prompt

Goal: Build the first runnable Datastream Publishing Portal UI shell as a standalone React app under `publishing_portal/`.

Start Section 1 of this build plan. I explicitly authorize Codex Astra to implement browser-visible frontend code for the Publishing Portal shell. Read the repository instructions, current status, active gate and frontend ownership rules. Follow the project governance process to preserve the existing Slipstream acceptance checkpoint and record authorization for the portal gate before editing app code.

Build a Library and one directly addressable report with Dashboard, Table and Print modes using consistent fixture data. Match Datastream's light and dark themes, typography, surfaces and controls. Make Library navigation, fixture search and the three report modes work. Clearly label any placeholders. Keep production services, storage, authentication, Hub wiring, Devstream integration and later reporting features outside this assignment.

Run the portal production build, focused navigation and report-mode checks, and the required repository checks. Document how to start the shell locally. Return changed files, verification results and remaining placeholders for my browser review. Stop at the end of Section 1.

## 2. Connect Devstream publishing and release the private reader experience

**Outcome.** An analyst can publish an approved report from Devstream, and an authorized reader can open it from Datastream Hub, the portal Library, or a direct link. Start with one private table snapshot through the complete flow before adding chart/dashboard snapshots, approved PDF and workbook output.

### Publishing and viewing

1. Establish the portal backend with server-derived actor and tenant identity, portal-owned metadata and private storage. Document the versioned publishing API and automate its contract checks before wiring the UI. Use a trusted Devstream adapter for approved data and files. Existing browser drafts and sharing metadata provide authoring context only. [Analytics workspace contract](../../contracts/analytics_workspace.md) · [Dashboard canvas contract](../../contracts/dashboard_canvas_state.md)
2. Add **Pin to Publishing** in Devstream. Repeated pins reopen the same private draft. Let the publisher preview the approved scope, choose an audience and explicitly release it. The portal provides Library search, collections, current and pinned version links, publisher and freshness metadata, and clear withdrawn or unavailable states. The Hub opens a configured portal URL without embedding report content or credentials.
3. Deliver Dashboard for approved chart and KPI layouts, Table for typed records with sort, filter, totals and bounded paging, and Print for approved print views or existing PDFs. Export the permitted data to genuine `.xlsx` with dates, precision and leading-zero identifiers intact. Treat untrusted text as data. Include report release, period and filter scope. Distinguish totals across all authorized filtered rows from current page totals.

### Contracts and acceptance

Use a stable `publication_id` and immutable `version_id`. Version the manifest and define its asset type, title, delivery mode, typed content, approved data scope, as-of date and permitted source references. Specify request and response fields, errors, sizes, service identity and retry behavior. A stable link resolves the current authorized release. A pinned link resolves an exact authorized version. Require the expected current version for a release change and commit it only once its files are readable. Repeated requests with the same key and content return the original result. Conflicting retries and partial writes preserve the last valid release.

Enforce tenant isolation and audience policy on list, search, open, query, drill and download. Treat View, Download, Build and Manage as distinct grants. A link identifies the report and the server checks access. Exclude source credentials, arbitrary query text, hidden rows or columns and unapproved evidence. Record publishing, rollback and withdrawal with actor, target release and time. Withdrawal controls hosted access.

Codex owns backend delivery and review. Frontend integration follows one bounded handoff per verified contract unless explicitly assigned to Codex. To advance, show an analyst publishing one report and a permitted reader opening it in a separate session after Devstream closes. Verify durable version identity after restart, denied cross-tenant and ungranted reads, access revocation on current and pinned links, safe retries, partial storage failure, and view versus download permission. Reconcile displayed and exported values against the approved snapshot. Codex reviews the evidence before the user makes the browser decision.

## 3. Deliver the enterprise report engine, refresh and distribution

**Outcome.** Business teams can replace representative SSRS workloads and use the same governed reports for interactive decisions, evidence review and recurring delivery. Deliver the reporting engine and validate it against real workloads before expanding distribution.

### Report engine and delivery

Support typed report definitions, reusable templates, validated parameters and defaults, grouped detail and subtotals, deterministic page breaks, repeating headers and footers, page numbers and print preview. Use background jobs for large renders, with visible progress and actionable failures. Produce consistent PDF and structured Excel outputs. Add managed subscriptions with time zones, recipient and parameter rules, audit history and safe retries. Resolve recipients and recheck access when delivery runs. Validate migration scope with at least a grouped finance report and a scheduled operations report.

### Governed refresh and added value

- Start with PostgreSQL refresh using approved source scope and durable server-managed read-only credentials. Current imports are stored snapshots with request-scoped credentials. Add flat-file replacement under the same dataset identity with a new validated revision. Validate schema, relationships and governed measures before promoting refresh results. Keep the last authorized successful result available with a visible stale state after failure. Show release, data as-of time and last successful refresh separately. Pinned releases retain their original snapshots. [PostgreSQL workspace contract](../../contracts/postgres_workspace.md) · [Saved dataset workflow](../../saved_datasets/README.md)
- Resolve live queries through an approved server adapter with bounded parameters under the current viewer's applicable grants. Let users compare periods or targets, find exceptions, drill to authorized contributing rows and save personal views. Version collections by exact member revisions. Add Data Hub discovery and **Open in Analytics** only for readers with Build permission.
- Resolve source evidence through Context Ledger and Slipstream when their contracts support access for the current reader. Scope cached results by permissions and inputs. Keep public links, secure embedding and additional authoring integrations for a separate product decision. [Datastream platform strategy](three_project_data_platform_review.md)

### Enterprise acceptance and operational readiness

Verify production identity and group mapping, tenant and data-scope isolation, audit retention, private storage and transport, backup and restore, and forward migrations and rollback. Agree on latency, concurrency, payload, export and recovery targets for representative reports, then measure against them. Instrument reads, refreshes, rendering and delivery. Keep report values and credentials out of logs.

Codex owns the service contracts and operational evidence. Break the UI into bounded assignments once the supporting contracts are ready. Verify multi-page totals, pagination, parameter errors and consistent Dashboard, Table, Print and export values against known inputs. Exercise failed and overlapping refreshes, access revocation on cached results and queued deliveries, retry without duplicate delivery, and restore of a publication and its files. Show a reader tracing a figure to permitted evidence. Return the results and known gaps for the user's rollout decision.
