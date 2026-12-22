# Publishing Portal private reports v1

All report routes are under /api/publishing/v1/reports. Use the same loopback host as the shared Datastream test session. The test publishers are dev and admin. The only recipient on this path is user in the configured test tenant. The Portal derives both tenant and actor from the verified session. Cookie writes require X-Datastream-CSRF from the test-session response. Legacy [private snapshots](publishing_portal_table_snapshot.md) and Slipstream CSV publishing retain their existing routes and payloads.

## Review and release

1. POST /api/publishing/v1/reports/review as dev. Send multipart/form-data with one text field named command containing JSON. Attach optional excel and rdl file parts, at most one of each. Include at least one attachment or a snapshot_approval_id in package.
2. Check the 200 response. It contains package (title, scope_label, as_of, source_app), view_actor_ids, assets with workbook/definition metadata, snapshot_sha256 (or null) and review_token. Review the bytes identified by the asset digests. For a snapshot, use the server-approved selection and compare its digest using the canonical TableSnapshot encoder in publishing_portal.backend.snapshots. The response creates no drafts and stores no uploaded files.
3. POST /api/publishing/v1/reports/releases with the same command and multipart files plus review_token as a top-level command field. Send Idempotency-Key as a unique 1–128 character header using ASCII letters, digits, underscores, hyphens, colons, at signs or dots. A 201 body contains schema_version (1), publication_id, version_id, publisher_actor_id and released_at (UTC ISO 8601). Retain the original command, key and bytes for retries. An identical retry returns the original receipt even after another version becomes current.

| Command field | Value |
| --- | --- |
| package.title, package.scope_label | Nonempty labels of at most 160 characters. |
| package.as_of | Calendar date in YYYY-MM-DD, separate from released_at. |
| package.source_app | devstream, slipstream or portal. |
| package.source_id | A non-sensitive opaque source reference, using the same syntax as Idempotency-Key. |
| package.source_revision | A lowercase SHA-256 hex fingerprint for the exact source revision or selected result. |
| package.snapshot_approval_id | Optional existing immutable table approval for this publisher and tenant. The Portal checks the approval and binds the exact stored manifest to the review. |
| view_actor_ids | Exactly ["user"]. |
| publication_id, expected_current_version_id | Omit both for a new report. For an update, supply both as 32 lowercase hex characters. Only the publication owner can advance the head. IDs and recipient are bound by the review token. |
| review_token | Release only. Copy the 64 lowercase hexadecimal characters returned by review. |

Limits are 10 MiB per multipart request, 8 MiB for .xlsx and 1 MiB for .rdl. Attachment names use letters, digits, underscores, spaces, periods, hyphens and parentheses with at most 120 characters. The Portal binds the normalized command, filenames, exact bytes and snapshot digest to the identity using the deployment's review key. Reviews consume no persistent space. A per-tenant quota holds up to 1,000 new report versions and 256 MiB of report contents and metadata. The Portal writes all release data and grants in one transaction before advancing the head.

## Read

| GET relative to /api/publishing/v1/reports | Response |
| --- | --- |
| /api/publishing/v1/reports (base path) | 200 {reports: [...]} with current versions granted to the account, newest first. Includes migrated legacy snapshots. |
| /{publication_id} | 200 report detail for the current version. |
| /{publication_id}/versions/{version_id} | 200 detail for the exact version. |
| /{publication_id}/assets/{asset_id} | 200 private attachment for the current version. |
| /{publication_id}/versions/{version_id}/assets/{asset_id} | 200 private attachment for the requested version. Use this path for download controls based on an already loaded detail response. |

The list item consists of receipt fields plus title, scope_label, as_of, source_app, has_snapshot and assets. Each asset has asset_id (excel or rdl), kind (the same value), filename, media_type, byte_length and sha256. List items omit snapshot rows and preview details. Details additionally include current_version_id, snapshot (null or the approved v1 table manifest without its source object), and the following on the relevant assets.

- **Excel workbook.** workbook.sheets lists worksheet names. On previewed visible sheets, rows are arrays of cell values in worksheet order. row_count and column_count give the worksheet extent through its last stored cell, including any gaps, and truncated indicates that the worksheet extends beyond the preview. The preview includes up to 200 rows and 30 columns on each of the first four visible worksheets. Unsupported sheets expose null rows and counts. A blank or omitted formula/error cell is null. Literal text retains leading zeros and has a 512-character preview limit. Dates and times are ISO strings, and durations are seconds. The workbook retains the original values and bytes. The supported format rejects macro content, external relationships and oversized or malformed workbook archives.
- **RDL definition.** definition contains schema_version ("2016") and parameter_names. The intake profile requires SSRS 2016 ReportSections with Body, and rejects DTDs, processing instructions, embedded code, custom executable items and inline connection properties. Use shared data source references for definitions with sources. The Portal does not run RDL expressions, execute data-source queries or render layouts. Use the separately approved snapshot for a companion data preview. [Microsoft RDL reference](https://learn.microsoft.com/en-us/sql/reporting-services/reports/report-definition-language-ssrs?view=sql-server-ver17)

All reads check the tenant and current View grant. Pinned reads and downloads also check the View grant of the selected version. Downloads contain the exact approved bytes with attachment disposition, nosniff and private, no-store caching. Report responses omit storage locators, source_id, source_revision and approval IDs. Existing reader links to snapshot publications can use the same publication and version IDs with this API.

## Withdraw a release

Use the owner's signed-in Python requests session `client`, the Hub origin `base`
and the original release receipt dictionary `receipt`. Keep the expected version
fixed across retries.

```python
api = base + "/api/publishing/v1"
identity = client.get(api + "/test-session", timeout=10).json()
result = client.post(f"{api}/reports/{receipt['publication_id']}/withdraw",
    headers={"X-Datastream-CSRF": identity["csrf_token"]},
    json={"expected_current_version_id": receipt["version_id"]}, timeout=10)
result.raise_for_status()
print(result.json())
```

HTTP 200 returns `publication_id`, `version_id` and UTC `withdrawn_at`.
Repeating this request returns the same receipt. A stale version gets 409,
an anonymous request 401, a reader or suspended publisher 403 and a different
owner or tenant 404. The transaction clears the head and retains every release,
attachment, snapshot, grant and retry record. Both libraries omit the publication.
All current and pinned reads including older attachments and snapshot URLs return
404. This also covers legacy table releases. A release replay cannot reopen the
publication. Publish under a new ID to share again. Previously downloaded files
remain on recipients' devices.

## Errors and retry

Errors use {error, code}. Common codes include 400 invalid_report_package or invalid_release, 401 authentication_required, 403 csrf_required, publish_forbidden or report_recipient_forbidden, 404 approval_not_found or release_not_found, 409 report_review_changed, idempotency_conflict or version_conflict, 413 request_too_large or asset_size_invalid, 422 invalid_asset or report_storage_limit and 503 storage_unavailable. A denied read and a missing report share the same response. A failed release consumes no key and preserves the current version. For changed bytes or a stale expected version, review the new command and use a fresh key.

Run python -m pytest -q tests/test_publishing_portal_reports.py from the repository root to exercise the deployed app over loopback with disposable state. The tests and the Windows platform smoke runner share the realistic workbook and RDL fixture generator in tests/run_datastream_platform_browser.py. The local service is started by the [Windows launcher](../datastream_windows_startup.md) or the [standalone Portal instructions](../../../publishing_portal/README.md).
