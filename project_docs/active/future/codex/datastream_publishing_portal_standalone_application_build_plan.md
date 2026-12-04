# Datastream Publishing Portal build plan

Product roadmap · [Current gate and delivery status](../../status/project_execution_status.md)

**Build an enterprise-grade, state-of-the-art successor to SQL Server Reporting Services (SSRS) for Datastream.** The portal should earn replacement on core reporting jobs through parameterized reports, precise pagination, dependable PDF and Excel exports, managed access, and scheduled delivery. Go further by letting readers move between Dashboard, Table, and Print on the same report release, compare results, and trace important figures to permitted contributing data and source evidence. Use SSRS as a capability benchmark. Assess legacy report migration against real workloads before promising RDL compatibility. [Microsoft Reporting Services overview](https://learn.microsoft.com/en-us/sql/reporting-services) · [Report parameters](https://learn.microsoft.com/en-us/sql/reporting-services/report-design/report-parameters-report-builder-and-report-designer) · [Subscriptions and delivery](https://learn.microsoft.com/en-us/sql/reporting-services/subscriptions/subscriptions-and-delivery-reporting-services)

Build the portal as a standalone sibling app in `publishing_portal/` within this repository. Give it its own deployable frontend, backend, database and private file storage as their sections come into scope. Datastream Hub is the entry point. Devstream owns authoring, source connections, analysis and refresh execution. The portal owns the reader experience, catalog, releases, grants and rendered outputs. Connect the apps through a versioned service contract. The portal should open directly and serve an authorized snapshot after Devstream closes.

The roadmap has three sections. Use the repository's single active gate and explicit user authorization to start an assignment.

## 1. Datastream-themed portal shell

The user closed Section 1 on December 2, 2026. The standalone Library and sample report support direct navigation and Dashboard, Table, and Print views. The [Portal README](../../../../publishing_portal/README.md) explains how to run it. The [authorization record](../../status/phase_authorization.json) preserves the closeout decision and verification under `publishing_portal_section_1_checkpoint`.

## 2. Connect Devstream publishing and release the private reader experience

**Available locally.** The Hub handles local test sign-in and routes publishers and readers to their allowed apps. Devstream can publish selected Data Hub rows and columns. Slipstream can publish selected document output. Both use preview, approval and release before the reader can open a private table snapshot from the Portal Library or a direct link. The [snapshot contract](../../contracts/publishing_portal_table_snapshot.md) defines current and pinned versions and per-request audience checks.

**Section outcome.** Extend that pilot into managed private reporting with approved chart, dashboard, print and workbook outputs.

### Publishing and viewing

1. Extend the trusted publishing adapter to approved Analytics results and files. Bind each approval to its exact source identity and scope. Existing browser drafts and sharing metadata provide authoring context only. [Analytics workspace contract](../../contracts/analytics_workspace.md) · [Dashboard canvas contract](../../contracts/dashboard_canvas_state.md)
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
