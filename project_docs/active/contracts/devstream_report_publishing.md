# Devstream private report publishing

The Windows Datastream launcher enables this API on the Devstream backend. Use the same Hub origin and Datastream test session as the rest of Devstream. The Hub's local proxy must route `/api/publishing/v1/devstream-reports` to Devstream before falling back to the Publishing service for the rest of `/api/publishing/v1`. This prefix keeps the existing session cookie in scope. GET uses the session cookie. POST also requires `X-Datastream-CSRF` from the Hub session. All routes require the local `dev` publisher. The recipient is `user`.

All paths below extend `/api/publishing/v1/devstream-reports`.

| Request | Success |
| --- | --- |
| GET `/datasets/{dataset_id}` | 200 `{title, fields: [{name, type}]}`. Fields have a suggested type of `text`, `integer`, `decimal`, `date` or `boolean`. |
| POST `/review` | 200 with reviewed report metadata, its asset digest, an immutable preview and a `review_id`. |
| GET `/reviews/{review_id}/rows?offset=100` | 200 with `{offset, rows, row_count, next_offset}` from the same review. `next_offset` is null on the last page. |
| POST `/reviews/{review_id}/release` | Send JSON `{ "confirm_snapshot": false }`, or `true` when separately approving the displayed companion snapshot. 201 includes `schema_version`, `publication_id`, `version_id`, `publisher_actor_id`, `released_at`, `stable_url` and `pinned_url`. |

## Review request

Send multipart form data with `command` as a JSON string and, for RDL, one file field named `rdl` with its original safe filename. Let the browser set the multipart content type. The command contains these fields.

| Field | Contract |
| --- | --- |
| `source` | Data Hub uses `{kind: "datahub", dataset_id, filters?}`. Filters use the Analytics structured filter contract and default to `[]`. Analytics uses `{kind: "analytics", result_fingerprint, source, query, dataset?, semantic_model?}` with the exact successful Analytics execution input and returned result fingerprint. `dataset` and `semantic_model` are needed only for inline execution when present in the original request. Send no client-supplied result rows. |
| `title`, `scope_label`, `as_of` | Nonempty titles and scope labels up to 160 characters. `as_of` is a calendar date in `YYYY-MM-DD`. |
| `columns` | Ordered array of 1–100 `{field, id, label, type}` objects. The field must occur in the result, and IDs and field names must be distinct. Use a unique wire-safe ID for each field, such as `column-1`. |
| `format` | `excel` for a generated workbook or `rdl` for the selected SSRS 2016 file. |
| `include_snapshot` | Boolean defaulting to false. Offer it for RDL to publish the same reviewed table with the definition after explicit snapshot confirmation. |
| `view_actor_ids` | If supplied, exactly `["user"]`. The API defaults to this fixed recipient. |
| `publication_id`, `expected_current_version_id` | Omit for a new report. To release an update, provide both IDs from the intended target and its expected head. |

The server resolves Data Hub saved revisions and re-executes Analytics with the selected source and query. `result_fingerprint` is present on successful non-metadata Analytics query responses. Re-run older saved results that lack it. Analytics publishes the selected result page, including its original limit, offset, filter tree and date period. Data Hub publishes all matching rows up to 10,000. Dates are calendar dates. The typed preview represents decimal and date values as strings, booleans and integers as their JSON scalar types, and missing values as null. Excel stores approved text literally and rejects values whose numeric precision Excel would round. The RDL attachment is stored as reviewed bytes and the Portal supplies its supported definition metadata. Command input is limited to 4 MiB, RDL to 1 MiB, generated Excel to 8 MiB, and a companion snapshot to 4 MiB.

## Review response and release

- `review_id` is an opaque ID. `expires_at` is Unix time in seconds. Reviews belong to the active session and expire after 30 minutes or when Devstream restarts.
- `package` contains `title`, `scope_label`, `as_of` and `source_app`. `view_actor_ids` is `["user"]`.
- `selection` contains `kind`, `source_revision`, `saved_revision` (integer or null), `result_fingerprint`, `filters`, `period` (null or `{field, start, end}`), `offset` and `total_result_rows`.
- `columns` echoes the ordered projection. `preview` contains the first 100 reviewed rows with the same shape as the rows endpoint. `include_snapshot` and `snapshot_sha256` show the selected companion preview. `snapshot_sha256` is null when no snapshot is included.
- `assets` uses the [Portal asset fields and metadata](publishing_portal_reports.md). Excel has `asset_id`, `kind`, `filename`, `media_type`, `byte_length`, `sha256`, and `workbook`. RDL substitutes `definition` for `workbook`.

Reviewing creates no reader-visible release. Changing the selection or RDL requires a fresh review. The first release attempt checks the source again and sends the Portal's exact reviewed command, files and review token with a server-generated `Idempotency-Key` derived from `review_id`. After an uncertain submission, retry the same review and confirmation while it is available. An identical retry targets the original release, even if the response was lost. After a restart or review expiry, check the Portal for any release from an uncertain attempt before starting a new review. The 201 response supplies the real Portal detail URLs.

Errors follow `{code, error}`. Handle 400 validation including `invalid_selection`, `invalid_release`, `snapshot_confirmation_required` and `invalid_offset`, 401 `authentication_required`, 403 `csrf_required` or `publish_forbidden`, 404 `selection_unavailable` or `review_not_found`, 409 `selection_changed` or Portal release conflicts, 413 size errors, 422 selection or asset validation, 502 `invalid_portal_response`, and 503 `portal_unavailable`, `storage_unavailable` or `publisher_busy`. Release conflicts require refreshing the intended report head or source and reviewing again. Connection loss or an invalid receipt calls for retrying the same release while its review is available.
