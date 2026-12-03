# Publishing Portal private table snapshot v1

## Trust boundary

`publishing_portal.backend.api.create_app` creates a standalone Flask API. The deployment provides an absolute `database_path`, a `resolve_identity(request)` function, and a `load_approved_table(principal, approval_id)` function. The Flask app has no static file route. Place the database and its SQLite journals outside all web roots in a directory writable and readable only by the Portal service account and authorized operators. The app rejects paths under the Portal app directory. Readers never receive a file path.

The identity resolver verifies the request credential and returns a `Principal` with server-derived `tenant_id`, `actor_id`, and `can_publish` (default false). Use stable, tenant-scoped subject IDs. The resolver returns `None` for missing or invalid credentials. The deployment owns credential verification and per-request authorization updates, and must enforce CSRF protection for writes if it uses browser cookies. No route reads identity claims from request JSON or trusts identity headers by default.

The approval loader resolves an immutable approval under the supplied tenant and publisher. It returns `None` for unknown, unapproved, or inaccessible results. Its result contains exactly `approval_id`, `tenant_id`, `publisher_actor_id`, and `manifest`. Portal checks the three identifiers against the request context. Each approval ID must identify one immutable approved table for that tenant and publisher. Issue a new approval ID for any data or scope change. The loader owns the approval decision and exports only approved rows, columns, labels, and provenance. Exclude source credentials, query text, hidden data, and unapproved references.

[Devstream Analytics](analytics_workspace.md) can resolve governed Data Hub or workspace sources and reports a source fingerprint. The loader needs a server-owned approval that binds the source version, exact projection and data scope to the verified publisher. Inline browser tables, cached result data, draft identifiers, and [Dashboard local sharing](dashboard_canvas_state.md) confer no approval. The local pilot below supplies separate identity and approval boundaries for Data Hub. Shared Datastream sign-in and the browser authoring flow need their own integration.

## Local Devstream pilot

`backend.publishing_portal` supplies the Portal's identity resolver and approved table loader. Run it from the repository root so Devstream Analytics uses its existing Data Hub catalog. The pilot HTTP service listens on loopback. Keep the legacy local Data Hub API and the private configuration and database files inside the trusted operator environment.

Provision private JSON settings outside the repository. The top-level fields are `schema_version: 1`, `credentials`, and `datahub_tenants`. Each credential entry has `tenant_id`, `actor_id`, `can_publish`, and `token_sha256`. Generate a separate 32-byte random URL-safe token per tenant actor (for example, Python's `secrets.token_urlsafe(32)`). Put only its lowercase SHA-256 hex digest in settings. Give the token to the intended publisher or reader through a private channel. The request supplies it as an `Authorization: Bearer …` credential. Portal rereads settings on requests, so removing a credential revokes its access to current and pinned releases. `datahub_tenants` maps each approved Data Hub dataset ID to one tenant ID. Settings, approvals and releases use distinct absolute paths outside the repository and web roots.

The operator's private approval specification contains `tenant_id`, `publisher_actor_id`, `dataset_id`, `title`, `scope_label`, `as_of`, and an ordered `columns` array. Each column supplies its Analytics `field` and the published column's `id`, `label`, and `type`. Optional `filters` use Analytics' structured rules. The adapter uses the real Analytics detail query and Data Hub governance checks. It requires explicit columns, rejects truncated results and validates the projected types. Preserve decimal precision and leading zeros by using source text columns where needed. Date projections accept a date or a timestamp at midnight with no offset or UTC, and validate the resulting calendar date.

1. Run `python -m backend.publishing_portal --settings <settings.json> preview <spec.json>`. Review the exact typed rows, fields, scope, and source fingerprint in a private terminal. Copy the displayed review hash.
2. Run `python -m backend.publishing_portal --settings <settings.json> approve <spec.json> --approvals <approvals.sqlite3> --reviewed-sha256 <hash>`. It re-runs the query and checks the hash of the specification and exact manifest. A changed source or scope requires a new review. The command prints the immutable `approval_id` and stores the approved bytes.
3. Run `python -m backend.publishing_portal --settings <settings.json> serve --approvals <approvals.sqlite3> --releases <releases.sqlite3>`. Use the publisher credential and approval ID to call the release route below. Use a separate reader credential to open the resulting URL. After approval, the Portal can publish and resolve the stored bytes independently of the original Data Hub file.

Run `python -m pytest -q tests/test_devstream_portal_integration.py` to verify the concrete settings and approval dependencies in-process. Set `DATASTREAM_PUBLISHING_HTTP=1` to run the same integration through a loopback HTTP listener.

## Local Datastream test accounts

`python -m backend.publishing_portal --settings <new-private-settings.json> init-test-accounts` creates `dev` (publisher) and `user` (reader) in the `datastream-test` tenant and prints their randomly generated passwords once. The file must be new and outside the repository and web roots. Use the same settings file for `serve`. The identity provider interface on `publishing_portal.backend.api.create_app` remains available for real sign-in.

The `/api/publishing/v1/test-session` route is registered when private settings include `test_accounts`. The service accepts test login only over loopback. Browser apps must proxy `/api/publishing/v1` on their own loopback origin to the same publishing service. The service uses an HttpOnly, SameSite=Strict cookie scoped to `/api/publishing/v1`. Sessions last up to four hours and resolve the current account on every request. Keep the CSRF token returned by the API in memory and send it as `X-Datastream-CSRF` on authenticated writes. Use separate browser profiles for the two accounts.

The Hub handles the test-session route itself using the same private settings and cookie format as the publishing service. Sign-in, account refresh and sign-out on the Hub work without the publishing service or the companion apps. The publisher sees all app cards, and the reader sees Slipstream and Publishing Portal. A request to open Devstream through the local Hub returns the reader to their Hub. The Hub, Slipstream and the Portal use the same loopback hostname for the shared cookie. The launch links carry neither credentials nor report contents.

| Method | Request and result |
| --- | --- |
| `POST` | JSON `{username, password}` and `X-Datastream-Test-Login: 1`. On success `200` with `{tenant_id, actor_id, can_publish, csrf_token}`. `400 invalid_test_login`, `401 invalid_test_credentials` or `403 test_login_forbidden` otherwise. |
| `GET` | `200` with the same session payload, or `401 authentication_required`. |
| `DELETE` | Requires `X-Datastream-CSRF`. Returns `204` with an empty body, or `401 authentication_required` or `403 csrf_required`. |

## Select and approve output

`GET /api/publishing/v1/selections/devstream/{dataset_id}` returns publisher-only `{title, fields: [{name, type}]}` for the chosen Data Hub entry. Named datasets use their saved workspace scope and check the tenant assignments of each included source. Remaining datetime fields are offered as text to preserve their full timestamp.

`POST /api/publishing/v1/selections/preview` takes JSON `{selection}` and returns `200` with `{manifest, reviewed_sha256}`. `POST /api/publishing/v1/selections/approve` takes `{selection, reviewed_sha256}` and returns `201` with `{approval_id}`. The verified publisher supplies identity. The server rebuilds the preview on approval and verifies that the exact selection and rows match before saving the snapshot. Release it using the release API and `view_actor_ids: ["user"]` for the test reader. Review the audience before releasing.

- `source: "devstream"` accepts `dataset_id`, `title`, `scope_label`, `as_of`, `columns` with `field`, `id`, `label` and `type`, and optional structured Analytics `filters`. The developer test account can choose local Data Hub datasets with no explicit tenant assignment, subject to the Analytics governance rules. Explicit tenant assignments are enforced.
- `source: "slipstream_export"` accepts `title`, `scope_label`, `as_of` and `csv`, the text of the selected UTF-8 CSV export. The Portal validates its shape and stores cells as strings, preserving leading zeros and decimal text. The snapshot fingerprint identifies the uploaded export contents. The CSV adapter takes the chosen export as supplied by the developer.

Selection requests are capped at 5 MiB. The same manifest limits apply to both sources. Errors include `400 invalid_selection`, `401 authentication_required`, `403 publish_forbidden` or `csrf_required`, `409 selection_changed`, `413 request_too_large`, and `422 selection_unavailable` or `snapshot_too_large`.

## Release and resolution

| Request | Success |
| --- | --- |
| `POST /api/publishing/v1/releases` | `201` with release metadata. Requires JSON and `Idempotency-Key`. |
| `GET /api/publishing/v1/publications` | `200` with `{publications}`. Each entry includes current release metadata, `title`, `scope_label` and `as_of`. Results include only the verified tenant and current View grants. |
| `GET /api/publishing/v1/publications/{publication_id}` | `200` with the current release metadata and `manifest`. |
| `GET /api/publishing/v1/publications/{publication_id}/versions/{version_id}` | `200` with the exact version's metadata and `manifest`. |

Release metadata contains `schema_version: 1`, stable `publication_id`, immutable `version_id`, server-derived `publisher_actor_id`, and UTC ISO 8601 `released_at`. The publication and version IDs are 32 lowercase hexadecimal characters. All responses carry `Cache-Control: private, no-store`.

The release body contains `approval_id` and `view_actor_ids`. The latter is a nonempty list of up to 100 distinct actor IDs in the publication's tenant. Body size is capped at 16 KiB. IDs and the request key accept 1–128 ASCII letters, digits, underscores, hyphens, colons, at signs, or dots. Omit `publication_id` and `expected_current_version_id` (or set both to null) to create a publication. Supply both to move an owned publication to a new release. The service checks publishing permission, ownership, tenant and expected current version. The server derives ownership from the first publisher. Publishing permission alone never grants View.

A stable read requires the caller's actor ID in the current audience. A pinned read requires the actor ID in both the current and pinned audiences. This makes a removal effective on both URL types and keeps a new audience member from reading a version released to a different audience. The service checks tenant and audience on every read. The URL identifies a version or publication and carries no authority. Library and table views use this same grant. Download, Build, withdrawal and rollback are outside this contract.

## Manifest

| Field | Type and meaning |
| --- | --- |
| `schema_version` | Integer `1`. |
| `asset_type`, `delivery_mode` | `table` and `snapshot`. |
| `title`, `scope_label` | Nonempty labels up to 160 characters after trimming. Scope describes exactly what was approved. |
| `as_of` | Approved data date in `YYYY-MM-DD`. Separate from the release timestamp. |
| `source` | `{kind, id, fingerprint}`. For `datahub` and `workspace`, ID is the permitted opaque source reference and fingerprint is the Analytics source fingerprint. For `slipstream_export`, both contain the SHA-256 of the CSV text after removing an optional UTF-8 BOM. |
| `columns` | 1–100 ordered `{id, label, type}` entries with unique column IDs. |
| `rows` | 0–10,000 ordered row arrays. Each row has exactly one value per column, in column order. The serialized UTF-8 manifest is capped at 4 MiB. |

Every column allows JSON `null`. `text` is a string up to 4,096 characters and preserves leading zeros and formula-like text as data. `integer` is a JSON integer in the interoperable range ±(2^53 − 1). `decimal` is a base-10 string up to 64 characters with an optional minus sign and fractional part, without exponent notation or redundant leading zeros. It preserves precision and trailing zeros. `date` is a valid calendar date in `YYYY-MM-DD`. `boolean` uses JSON `true` or `false`. Unknown fields are rejected in commands, approvals and manifests.

## Durability and errors

The Portal stores publication ownership, release metadata, audience grants, request keys and private table bytes in one database. It writes and checks the table bytes before moving the current-version pointer, within a single transaction. A failed transaction leaves the last valid release and its grants intact. Reopening the database restores current and pinned version resolution without Devstream or a second source lookup.

Request keys are scoped to the verified tenant and publisher. Repeating the same key with the same command returns the original response, even after the head advances. Audience order is immaterial. A different command with the same key returns a conflict. The immutable approval ID identifies snapshot content for replay. A failed transaction does not consume the request key. Retry a transient failure with the same key and command. A stale head requires a fresh expected version and a distinct command.

| Status | Codes |
| --- | --- |
| 400 | `invalid_release` for malformed JSON, unexpected fields, invalid IDs, or a missing or invalid key. |
| 401 | `authentication_required`. |
| 403 | `publish_forbidden` for an authenticated caller without publishing permission. |
| 404 | `approval_not_found` or `release_not_found`. The latter covers missing, cross-tenant, mismatched version and denied targets. |
| 409 | `idempotency_conflict` or `version_conflict`. |
| 413 | `request_too_large`. |
| 422 | `invalid_snapshot` or `snapshot_too_large` for invalid approved content. |
| 503 | `identity_unavailable`, `approval_unavailable`, or `storage_unavailable`. |

API errors use `{error, code}` with a safe description and no report values. Test with `python -m pytest -q tests/test_publishing_portal_snapshots.py`.
