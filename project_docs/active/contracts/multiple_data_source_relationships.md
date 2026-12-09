# Multiple Data Source Relationship Contract

## Status

Verified backend contract for durable relationship configuration, candidate profiling, validation diagnostics, workspace-isolated CRUD, explicitly selected backend execution, and automatic AI Chat resolution from the active Data Model. It does not authorize frontend behavior.

## Contract Version

Stored relationship objects use `contract_version: "multi_source_relationships_v1"`. Candidate proposals are not stored relationship objects and carry a deterministic `candidate_id` instead of a `relationship_id`. Additive response fields may be introduced within this version; renamed fields or changed meanings require a new version or compatibility adapter.

## Relationship Object

| Field | Meaning |
| --- | --- |
| `relationship_id` | Stable server-generated `rel_` identity |
| `workspace_id` | Workspace that owns and isolates the relationship |
| `left_source_id`, `right_source_id` | Two different catalog sources that must both be members of the owning workspace |
| `field_pairs` | One or more ordered `{ left_field, right_field }` pairs; repeated fields and empty pairs are rejected |
| `cardinality` | `one_to_one`, `one_to_many`, `many_to_one`, or `many_to_many` |
| `execution_mode` | `semantic` for engine-owned lookup execution or `legacy_merge` for explicit merge compatibility |
| `join_behavior` | `null` for semantic relationships. Explicit `inner`, `left`, `right`, or `full` for legacy merges. |
| `filter_direction` | Derived from cardinality for semantic relationships. The unique side filters the repeating side, and one-to-one exposes both endpoints at the anchored grain. Legacy values remain stored metadata. |
| `is_active` | Whether the relationship belongs to the active model graph; activation still does not execute it |
| `is_suggested` | Whether the saved configuration originated from a candidate proposal |
| `is_confirmed` | Explicit user or caller confirmation; required before activation |
| `validation_state` | `unvalidated`, `valid`, `invalid`, `stale`, or `blocked` |
| `diagnostics` | Ordered, value-safe explanations from the latest validation |
| `source_fingerprints` | Left and right `source_id`, `content_fingerprint`, and `schema_version` used by the latest validation |
| `version` | Monotonic relationship version advanced by every durable mutation |
| `created_at`, `updated_at`, `validated_at` | ISO-8601 lifecycle timestamps; `validated_at` is null until profiling succeeds |

Ordinary creation stores an inactive `unvalidated` draft. An ordinary configuration edit clears old evidence and deactivates the link. A create or edit that requests `is_active: true` and explicitly sends the JSON boolean `is_confirmed: true` validates the proposed configuration and stores a confirmed, active link in a single mutation. For semantic creates and key previews, `cardinality` may be omitted so the engine infers the observed cardinality (`one_to_one`, `one_to_many`, `many_to_one`, or blocked `many_to_many`) from the selected columns and derives `filter_direction` automatically. An invalid proposal leaves the stored relationship and workspace version intact. A successful mutation advances the workspace version once. Deactivation is always permitted.

To reverse a semantic link, send both endpoint IDs, reversed ordered field pairs, cardinality in the submitted order, and saved `version`. The relationship ID and results stay stable. For older API clients explicitly editing a legacy merge, the supplied merge behavior is relative to the submitted order. Preserving that behavior across an endpoint swap requires swapping `left` with `right` retention and `left_to_right` with `right_to_left` direction.

## Validation Semantics

Validation reads each existing source through the established Data Hub dataset loader solely to compute aggregate evidence. It does not merge dataframes, return source values, compile a join, or change global single-source state.

The validator first rechecks workspace existence, source existence, membership, configured field existence, and compatible type families. Numeric fields are compatible with numeric fields, strings with strings, datetimes with datetimes, and booleans with booleans. A missing field produces `relationship_field_missing`; an incompatible pair produces `relationship_type_mismatch`. Both states are `invalid`.

For compatible field pairs, the validator profiles complete single or composite keys. `relationship_key_profile` includes aggregate row counts, null rates, distinct-key counts, uniqueness, unmatched-key counts and rates, estimated matched rows, and estimated multiplication relative to the reported `row_multiplication_basis`. `left_without_match_rows` and `right_without_match_rows` count rows with a complete key and no counterpart. Missing keys are counted separately in `left_missing_rows` and `right_missing_rows`. For semantic links the informational `semantic_relationship_execution` diagnostic carries a plain-language `message` and `evidence.retained_unmatched_sides` and `evidence.filter_direction`. Retention describes eligible endpoint roles in the submitted order.

`relationship_key_nulls` and `relationship_unmatched_keys` report coverage. For example, a case without a payment contributes no rows to a payment-grain analysis. Estimated multiplication above `2.0` remains a warning. Severity `error` means the proposed relationship cannot activate.

Observed uniqueness must support the declaration. `one_to_one` requires both sides unique, `one_to_many` requires the left side unique, and `many_to_one` requires the right side unique. A mismatch produces `declared_cardinality_mismatch` and an `invalid` state. A declared `many_to_many` relationship always receives `many_to_many_execution_unsupported` and is `blocked`, even when observed duplicates support that declaration.

The active source graph is treated as undirected for safety. If the relationship being validated would connect sources that already have an active path, validation emits both `relationship_cycle` and `ambiguous_active_path` and marks the relationship `blocked`. It therefore cannot be activated. These diagnostics describe model safety only and do not imply an execution engine exists.

After validation, each read compares the stored left and right source fingerprints and schema versions with current catalog truth. Any change transitions the validation to `stale`, deactivates the relationship, replaces prior diagnostics with `relationship_source_stale`, and advances the relationship and workspace versions once. Fresh validation is required before reactivation.

Every diagnostic contains stable `code`, `severity`, `message`, and `next_action` fields. Aggregate evidence is nested under `evidence`. Diagnostics do not expose source rows, key values, private locators, or filesystem paths.

`POST /api/data-workspaces/<workspace_id>/relationship-key-preview` accepts `left_source_id`, `right_source_id`, `field_pairs`, `cardinality`, and optional `execution_mode: "semantic"`. Send the optional existing `relationship_id` to exclude that edge when recommending source order. The response is `{ diagnostics }` and makes no write or activation decision. The key profile includes exact missing and repeated row counts and preview-only `left_issue_sample` and `right_issue_sample` arrays of up to 50 source row positions each. Items contain a 1-based `row_number` and a `reason` of `missing` or `repeated`.

Preview evidence includes `observed_cardinality` for the submitted order, `recommended_order` as `as_selected` or `swap`, and `recommended_cardinality` for the recommended order. Recommendations prefer the repeating side, then proximity to the analysis grain, then workspace order.

## Candidate Profiling

`POST /api/data-workspaces/<workspace_id>/relationship-candidates` takes no body. PostgreSQL workspaces return declared constraints captured during import when both current snapshots are members and still contain all paired fields. Each candidate includes ordered `field_pairs`, `evidence.kind: postgres_foreign_key`, `evidence.constraint_name`, and `evidence.referencing_source_id`. The referencing side comes first with `many_to_one`, including when the referenced table is primary. Candidates include `existing_relationship_id` and `activation_check` from validation against current snapshots. Suggestions still require confirmation. Confidence identifies declared metadata. For non-PostgreSQL workspaces, the compatible-name and overlapping-key profiler remains available. Both candidate types send `execution_mode: "semantic"` and omit `join_behavior`.

Every candidate returns `is_active: false`, `is_suggested: true`, `is_confirmed: false`, and `confirmation_required: true`. The candidate request does not save a link. After the user confirms, submit the selected fields and configuration as a create or edit with both activation booleans. A saved and active relationship can retain `is_suggested: true` as provenance.

## Endpoints

| Method and path | Behavior |
| --- | --- |
| `POST /api/data-workspaces/<workspace_id>/relationships` | Create a draft. `validate: true` optionally profiles it. When confirmed and active are both true, atomically validate and create an active relationship. |
| `GET /api/data-workspaces/<workspace_id>/relationships` | List only that workspace's relationships and reconcile stale validation state. |
| `GET /api/data-workspaces/<workspace_id>/relationships/<relationship_id>` | Retrieve one workspace-isolated relationship and reconcile staleness. |
| `PATCH /api/data-workspaces/<workspace_id>/relationships/<relationship_id>` | Edit configuration, confirm, activate, or deactivate. Optional `version` enforces optimistic concurrency. |
| `DELETE /api/data-workspaces/<workspace_id>/relationships/<relationship_id>` | Delete relationship metadata without deleting either source. |
| `POST /api/data-workspaces/<workspace_id>/relationships/<relationship_id>/validate` | Refresh profiling, fingerprints, state, and diagnostics without executing a join. |
| `POST /api/data-workspaces/<workspace_id>/relationship-candidates` | Return inactive, non-persisted candidate proposals. |

Successful single-record responses use `{ relationship }`; list responses use `{ relationships }`; candidate responses use `{ candidates }`. Delete returns HTTP 204.

## Errors and Isolation

Errors use `{ error: { code, message } }`, with validation diagnostics added to `error.diagnostics` when activation fails. Missing workspaces, sources, and workspace-scoped relationships return HTTP 404. `source_not_in_workspace`, `relationship_version_conflict`, and `relationship_confirmation_required` return HTTP 409. A version conflict can indicate a graph or source change during validation. Refresh server state and retain the user's pending edits. Unavailable source storage returns HTTP 409. A freshly invalid or blocked proposal returns HTTP 422 with `relationship_not_activatable` and diagnostics for the submitted proposal. Those diagnostics are returned to the caller and are not saved over an existing relationship.

Relationship lookup always includes both `workspace_id` and `relationship_id`. A relationship ID requested through another workspace returns `relationship_not_found` and does not reveal its real owner. Removing a source through Data Hub also removes every relationship with that source as an endpoint, using the database foreign keys in the same transaction. Relationships between remaining sources are retained. Deleting a relationship through its own endpoint only removes that relationship.

## Verified Execution Semantics

Multi-source execution accepts only relationship IDs explicitly present in the verified `analysis_context`. Every relationship is reloaded through the requested workspace and must be active, confirmed, freshly `valid`, and not `many_to_many`. The selected edges must form exactly one connected acyclic tree over the ordered selected sources. Missing, cross-workspace, stale, inactive, blocked, invalid, cyclic, disconnected, or ambiguous selections are refused; the executor never chooses an unrequested relationship or activates a candidate.

Legacy merges start from the workspace primary. Semantic execution starts from a source that reaches every selected table through unique lookups. Prefer the primary when eligible, then persisted membership order. The workspace primary identity stays unchanged. The ordered selected source IDs determine deterministic traversal, with relationship ID used only as a stable tie-breaker inside the already explicit tree. Single and composite field pairs are supported. Every physical field is emitted as `<workspace_alias>.<source_field>`. The composed semantic model keeps IDs, names, physical fields, filter fields, and formula references qualified while exposing separate business-readable labels and aliases for interpretation and presentation.

Each semantic step keeps every accumulated analysis row and attaches values from a unique lookup. One-to-many and many-to-one describe the same supported traversal when the analysis approaches the repeating endpoint. One-to-one supports traversal from either endpoint while preserving the root analysis grain. Lookup-only rows never enter that result. Any null component in a single or composite key leaves the lookup unmatched. A missing match produces blank lookup values, including at subsequent hops.

Lookup filters apply to the expanded analysis rows at query time. A filter for a lookup value keeps matching analysis rows. An explicit blank filter can select analysis rows without a lookup value. Row counts describe analysis rows. After filters, column and formula measures on repeating lookup sources count each complete lookup key once per group and independently once for the overall summary. Group values may therefore be nonadditive. Explicit paths that require expansion or mix execution modes are refused.

Power BI Model view provides the reference for regular many-to-one expansion and separately defined filter propagation. Power Query Merge is a transformation with explicit join kinds. Power BI also defines full outer expansion for regular one-to-one relationships, limited relationships, and configurable propagation. Devstream's one-to-one contract stays anchored to the selected analysis grain. [Power BI model relationships](https://learn.microsoft.com/power-bi/transform-model/desktop-relationships-understand) and [Power Query Merge](https://learn.microsoft.com/power-query/merge-queries-overview).

The pandas executor refuses a result above either `250000` rows or `5.0` times the analysis-grain row count. Legacy execution checks the fresh pairwise estimate before the first merge. Each mode checks step estimates and actual rows. Returned `analysis_lineage` includes ordered sources and relationships, execution mode, filter direction, relationship versions, fingerprints, field origins, join order, aggregate unmatched-key evidence, `primary_grain.source_id` (actual row grain), `primary_source_id` (workspace primary), `lookup_measure_grains`, `excluded_sources`, and fanout. Raw relationship keys are never returned.

## Automatic AI Chat Model Resolution

Decision Chat may receive only the current `workspace_id`. The server reads the persisted active relationship graph, reconciles fresh validation evidence for every active edge, and produces deterministic ordered `source_ids` and `relationship_ids` before calling the same bounded executor. Persisted workspace-membership order fixes source order; traversal from the analysis grain fixes relationship order.

Inactive drafts are never selected. An active edge must remain confirmed, freshly `valid`, executable, and attached to workspace members. An active graph must be one connected acyclic tree containing the workspace primary source. When semantic facts share a dimension, automatic resolution selects the largest lookup path containing the primary, breaking ties by primary preference and membership order. Lineage reports excluded sources. Explicit selection of both incompatible facts fails. Stale, blocked, invalid, many-to-many, disconnected, cyclic, and ambiguous active state is refused with Data Model repair guidance. Chat never validates, confirms, activates, repairs, or substitutes a relationship. A workspace with no active edge retains primary-only one-source behavior.

## Compatibility Boundary

New semantic authoring sends confirmed endpoints, field pairs, and cardinality with `execution_mode: "semantic"`. The API also defaults to semantic when no explicit merge is provided. Cardinality determines execution and filter direction, and semantic requests need neither `join_behavior` nor `filter_direction`. For existing API clients, a create request supplying an explicit `join_behavior` without a mode still invokes the legacy merge contract. An existing relationship's mode is immutable through PATCH.

Existing workspace rows and saved model definitions without a mode reopen as `legacy_merge` with identical stored joins, including merge retention and pandas null matching. Semantic saves retain their mode on reopen. An editor can show the stored legacy behavior as read-only context. To adopt semantic execution, create and confirm a replacement semantic relationship after deactivating the legacy edge.

The existing source, workspace, upload, Data Hub, and global-state compatibility paths remain unchanged. `relationship_ids` stays empty for one-source consumers. `/api/nlp/chart` continues to require an explicit multi-source `analysis_context`. Decision Chat accepts that compatibility form or resolves the active model from `workspace_id` and verified Decision Chat session state.
