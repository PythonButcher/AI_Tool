# Dataset-scoped semantic models API

## Routes

The collection path is `/api/datahub/datasets/<dataset_id>/semantic-models`. Use the ID returned by `GET /api/datahub/datasets` and URL encode each path segment. Send `Content-Type: application/json` for both POSTs. The API reads a catalog record directly and does not activate a working workspace.

| Operation | Input | Response |
| --- | --- | --- |
| List | `GET` collection | `200 { dataset, capabilities, fields, suggestions, models, dependency_readiness }`. |
| Read | `GET /<model_id>?revision=<positive integer>`, with revision optional | `200 { model, dependency_readiness }`. The default is the latest revision for this model and dataset. |
| Validate | `POST /validate` with `expected_dataset_revision`, `expected_dependency` and `definition` | `200 { valid, normalized_definition, diagnostics }`. Invalid definitions include diagnostics and a null normalized definition. |
| Save | `POST` collection with the validation input and `request_id`. Include both `model_id` and `expected_model_revision` to append. | `201 { model, replayed: false }` on commit. The exact request returns its original revision as `200 { model, replayed: true }`. |

## Identity and save behavior

On an authorable collection, copy `dataset.dataset_revision` and `dataset.dependencies[0]` into both validate and save. A named dataset has a numbered revision and pinned source evidence. A discoverable legacy entry has a null revision and uses its current source fingerprint and schema version. Unpublished working uploads are outside this route. A named dataset needs one saved member and a scope without saved relationships. A discoverable legacy entry is modeled as its catalog source regardless of any open workspace.

The list shows each model's latest revision, ordered by save time descending. Read that revision by model ID, or request an earlier positive revision explicitly. A stored revision always returns its original definition and dataset anchor. Readiness reflects current dependencies, including changed dataset revisions and current source governance. If collection readiness is unavailable, it still returns model summaries with empty fields, dependencies, and suggestions.

Create omits both `model_id` and `expected_model_revision`. Append sends both with the latest model revision the editor used. A save can bind a new model revision to the current dataset revision after the draft is explicitly rebound and passes validation. Model names are labels. A model ID identifies the version history. Deleting the catalog dataset removes its model revisions and retry receipts.

Generate one request ID per logical save. Retry the same body and ID after an ambiguous result. The server compares the submitted JSON before normalization, ignoring object key order and preserving array order. The ID is scoped to the dataset. An exact replay returns the committed model even if later revisions exist or dependencies have since drifted. Refresh the collection or read the model separately to obtain current readiness or the latest revision. A different draft, target, or expected version requires a new request ID. Failed saves do not consume an ID.

## Authoring rules

- Field IDs are derived from the source ID and exact field name. Copy them from the response, including inside formula references. A new source or renamed column requires deliberate field rebinding. The authoring context serves at most 250 fields. Suggestions are editable candidates inferred from a sample of up to 200 rows. It returns schema, field metadata and suggestions without row values or private locators.
- Declare a nonempty fact grain. Select each key field once. An empty key list warns and still validates. This release checks field bindings. Key uniqueness, derived dimensions and join diagnostics are part of star modeling.
- Define at most 250 dimensions and 100 metrics. Define one dimension per field. Each metric has a distinct ID and a distinct case-insensitive name within a definition. An editor should preserve metric IDs across revisions when changing the same metric.
- For `column_aggregation`, send `field_id`. For `derived_formula`, send up to 1,024 characters of arithmetic using bracketed field IDs, finite numeric literals, parentheses, unary signs and `+ - * / % **`. A formula aggregates each referenced field first, then combines the results. Validation checks the grammar without evaluating the formula. For `count_rows`, send aggregation `count` alone.
- `sum`, `mean`, `min`, and `max` require usable numeric values in each referenced field. An explicit `count` on a field counts non-null values. `nunique` counts distinct non-null values. Existing aliases `total`, `avg`, `average`, `count_non_null`, `distinct_count`, and `count_distinct` normalize to the canonical values. Metric definitions in this release have no filters.
- Text is trimmed. The model, dimension and metric names are required and limited to 120 characters. Grain is limited to 160, descriptions to 1,000, unit to 80, and owner to 120. At most 25 nonempty aliases of up to 120 characters are allowed. The normalized definition fills optional metadata with empty strings and optional aliases with an empty array.
- Each diagnostic contains `code`, `severity`, `message`, and a slash-delimited `path` into the submitted definition. The root path is `/`. Preserve the user's draft when validation or save fails. A draft containing only warnings can be saved.

## Response types

```ts
type Aggregation = 'sum' | 'mean' | 'min' | 'max' | 'count' | 'nunique';
type AggregationInput = Aggregation | 'total' | 'avg' | 'average' |
  'count_non_null' | 'distinct_count' | 'count_distinct';
type MetricKind = 'column_aggregation' | 'derived_formula' | 'count_rows';
type MetricInput =
  | { kind: 'column_aggregation'; field_id: string; aggregation: AggregationInput }
  | { kind: 'derived_formula'; formula: string; aggregation: AggregationInput }
  | { kind: 'count_rows'; aggregation: 'count' | 'count_non_null' };
type MetricMetadata = { description: string; unit: string; owner: string; aliases: string[] };
type MetricIdentity = { metric_id: string; name: string };
type Metric = MetricIdentity & Partial<MetricMetadata> & MetricInput;
type NormalizedMetric = MetricIdentity & MetricMetadata & MetricInput & { aggregation: Aggregation };
type Dimension = { field_id: string; name: string; description?: string };
type Definition = {
  name: string;
  description?: string;
  fact: { grain: string; key_field_ids: string[] };
  dimensions: Dimension[];
  metrics: Metric[];
};
type NormalizedDefinition = Omit<Definition, 'description' | 'dimensions' | 'metrics'> & {
  description: string;
  dimensions: Required<Dimension>[];
  metrics: NormalizedMetric[];
};
type Dependency = { source_id: string; fingerprint: string; schema_version: number };
type Dataset = {
  dataset_id: string;
  dataset_revision: number | null;
  name: string;
  kind: 'source' | 'refined' | 'model' | 'legacy';
  dependencies: [] | [Dependency];
};
type Readiness =
  | { status: 'ready'; code: null; message: null }
  | { status: 'missing'; code: 'semantic_model_dependency_missing'; message: string }
  | { status: 'changed'; code: 'semantic_model_dependency_changed'; message: string }
  | { status: 'unsupported'; code: 'semantic_model_dataset_unsupported'; message: string }
  | { status: 'blocked'; code: 'semantic_model_governance_blocked'; message: string };
type Diagnostic = { code: string; severity: 'error' | 'warning'; message: string; path: string };
type Collection = {
  dataset: Dataset;
  capabilities: { mode: 'single_source'; can_author: boolean; metric_kinds: MetricKind[]; aggregations: Aggregation[] };
  fields: { field_id: string; name: string; position: number; data_type: string; nullable: boolean }[];
  suggestions: { sample_rows: number; key_field_ids: string[]; dimensions: Dimension[]; metrics: Metric[] };
  models: { model_id: string; latest_revision: number; name: string; saved_at: string }[];
  dependency_readiness: Readiness;
};
type Model = {
  model_id: string;
  model_revision: number;
  dataset: Dataset & { dependencies: [Dependency] };
  definition: NormalizedDefinition;
  saved_at: string;
};
type ReadModel = { model: Model; dependency_readiness: Readiness };
type ValidateRequest = { expected_dataset_revision: number | null; expected_dependency: Dependency; definition: Definition };
type Validation =
  | { valid: true; normalized_definition: NormalizedDefinition; diagnostics: Diagnostic[] }
  | { valid: false; normalized_definition: null; diagnostics: Diagnostic[] };
type SaveRequest = ValidateRequest & { request_id: string } &
  ({ model_id?: never; expected_model_revision?: never } | { model_id: string; expected_model_revision: number });
type SaveResponse = { model: Model; replayed: boolean };
type ApiError = { error: { message: string } & (
  | { code: 'semantic_model_dataset_revision_conflict'; current_dataset_revision: number | null }
  | { code: 'semantic_model_revision_conflict'; current_model_revision: number }
  | { code: 'invalid_semantic_model_definition'; diagnostics: Diagnostic[] }
  | { code: 'invalid_semantic_model_request' | 'invalid_semantic_model_revision' | 'semantic_model_dataset_not_found' |
      'semantic_model_not_found' | 'semantic_model_request_conflict' | 'semantic_model_dependency_missing' |
      'semantic_model_dependency_changed' | 'semantic_model_dataset_unsupported' | 'semantic_model_governance_blocked' |
      'semantic_model_unavailable' | 'semantic_model_busy' }
) };
```

## Error responses

Each row is an exact example of the `error` object inside the response. Use the status and code for handling and the message and diagnostics for explanation. A malformed JSON body, invalid revision selector, missing append field, or invalid expected identity yields 400. The save request ID accepts up to 128 printable characters and cannot consist solely of whitespace.

| HTTP | Example error object |
| --- | --- |
| 400 | `{"code":"invalid_semantic_model_request","message":"Supply a definition and the expected dataset and source identity."}` |
| 400 | `{"code":"invalid_semantic_model_revision","message":"Supply one positive model revision."}` |
| 404 | `{"code":"semantic_model_dataset_not_found","message":"Dataset not found in Data Hub."}` |
| 404 | `{"code":"semantic_model_not_found","message":"Model revision not found for this dataset."}` |
| 409 | `{"code":"semantic_model_dataset_revision_conflict","message":"The dataset revision changed. Reload the dataset.","current_dataset_revision":2}` |
| 409 | `{"code":"semantic_model_revision_conflict","message":"The model has a newer revision. Reopen it before saving.","current_model_revision":2}` |
| 409 | `{"code":"semantic_model_request_conflict","message":"This request ID belongs to a different save."}` |
| 409 | `{"code":"semantic_model_dependency_missing","message":"The dataset source is missing or cannot be read."}` |
| 409 | `{"code":"semantic_model_dependency_changed","message":"The source content or schema changed. Reload the dataset before saving."}` |
| 422 | `{"code":"semantic_model_dataset_unsupported","message":"Choose a dataset backed by one source without saved relationships."}` |
| 422 | `{"code":"semantic_model_governance_blocked","message":"The source governance policy blocks semantic model authoring."}` |
| 422 | `{"code":"invalid_semantic_model_definition","message":"Correct the semantic model validation errors before saving.","diagnostics":[{"code":"unknown_field","severity":"error","message":"Choose a field from the selected dataset.","path":"/fact/key_field_ids/0"}]}` |
| 500 | `{"code":"semantic_model_unavailable","message":"The semantic model could not be accessed. Try again."}` |
| 503 | `{"code":"semantic_model_busy","message":"The dataset is busy. Try the same request again."}` |

If the same invalid field is sent to validate, the response is HTTP 200 with `{"valid":false,"normalized_definition":null,"diagnostics":[{"code":"unknown_field","severity":"error","message":"Choose a field from the selected dataset.","path":"/fact/key_field_ids/0"}]}`. A governance block gives a safe explanation without returning policy evidence, sample values, or locators.

## JSON fixtures

### Collection with no saved models

This response comes from a two-row legacy CSV fixture. For a named Data Hub entry, the same shape uses its catalog ID, numbered dataset revision and pinned dependency.

```json
{
  "dataset": {
    "dataset_id": "legacy-orders",
    "dataset_revision": null,
    "name": "Imported orders",
    "kind": "legacy",
    "dependencies": [
      {
        "source_id": "legacy-orders",
        "fingerprint": "sha256:0a2ef34f6fe38864e92a4c1a21b6f5597c6a4ec9cd92be2ef8666b245887be4c",
        "schema_version": 1
      }
    ]
  },
  "capabilities": {
    "mode": "single_source",
    "can_author": true,
    "metric_kinds": ["column_aggregation", "derived_formula", "count_rows"],
    "aggregations": ["sum", "mean", "min", "max", "count", "nunique"]
  },
  "fields": [
    {"field_id": "field_67458bfdbffc6066cdbca56b0af48189", "name": "line_id", "position": 0, "data_type": "int64", "nullable": false},
    {"field_id": "field_5a6ec752192eeb6840439cdc805562d7", "name": "region", "position": 1, "data_type": "object", "nullable": false},
    {"field_id": "field_c5f15f4afebb6fea090c24e4c512e819", "name": "sales", "position": 2, "data_type": "int64", "nullable": false},
    {"field_id": "field_e47903cfc8991562b807e71d09b39f7a", "name": "cost", "position": 3, "data_type": "int64", "nullable": false}
  ],
  "suggestions": {
    "sample_rows": 2,
    "key_field_ids": ["field_67458bfdbffc6066cdbca56b0af48189"],
    "dimensions": [
      {"field_id": "field_67458bfdbffc6066cdbca56b0af48189", "name": "line_id"},
      {"field_id": "field_5a6ec752192eeb6840439cdc805562d7", "name": "region"}
    ],
    "metrics": [
      {"metric_id": "metric_field_c5f15f4afebb6fea090c24e4c512e819", "name": "sales", "kind": "column_aggregation", "field_id": "field_c5f15f4afebb6fea090c24e4c512e819", "aggregation": "sum"},
      {"metric_id": "metric_field_e47903cfc8991562b807e71d09b39f7a", "name": "cost", "kind": "column_aggregation", "field_id": "field_e47903cfc8991562b807e71d09b39f7a", "aggregation": "sum"}
    ]
  },
  "models": [],
  "dependency_readiness": {"status": "ready", "code": null, "message": null}
}
```

### Create request

To validate this draft, post the same object without `request_id` to `/validate`. An append to revision 1 adds `"model_id": "sm_a1b2c3d4e5f60123456789abcdef0123"` and `"expected_model_revision": 1` and uses a fresh request ID.

```json
{
  "request_id": "orders-model-create-1",
  "expected_dataset_revision": null,
  "expected_dependency": {
    "source_id": "legacy-orders",
    "fingerprint": "sha256:0a2ef34f6fe38864e92a4c1a21b6f5597c6a4ec9cd92be2ef8666b245887be4c",
    "schema_version": 1
  },
  "definition": {
    "name": "Order margins",
    "fact": {
      "grain": "One row per order line",
      "key_field_ids": ["field_67458bfdbffc6066cdbca56b0af48189"]
    },
    "dimensions": [{"field_id": "field_5a6ec752192eeb6840439cdc805562d7", "name": "Region"}],
    "metrics": [
      {
        "metric_id": "margin",
        "name": "Margin",
        "kind": "derived_formula",
        "aggregation": "sum",
        "formula": "[field_c5f15f4afebb6fea090c24e4c512e819] - [field_e47903cfc8991562b807e71d09b39f7a]",
        "unit": "USD"
      }
    ]
  }
}
```

### Save response

The example uses a representative generated ID and timestamp. Validate success returns `valid: true`, `diagnostics: []` and the exact definition below as `normalized_definition`. A read returns the same `model` and the current `dependency_readiness` object. An exact replay returns this `model` with `replayed: true`.

```json
{
  "model": {
    "model_id": "sm_a1b2c3d4e5f60123456789abcdef0123",
    "model_revision": 1,
    "saved_at": "2026-11-29T15:45:00Z",
    "dataset": {
      "dataset_id": "legacy-orders",
      "dataset_revision": null,
      "name": "Imported orders",
      "kind": "legacy",
      "dependencies": [
        {
          "source_id": "legacy-orders",
          "fingerprint": "sha256:0a2ef34f6fe38864e92a4c1a21b6f5597c6a4ec9cd92be2ef8666b245887be4c",
          "schema_version": 1
        }
      ]
    },
    "definition": {
      "name": "Order margins",
      "description": "",
      "fact": {
        "grain": "One row per order line",
        "key_field_ids": ["field_67458bfdbffc6066cdbca56b0af48189"]
      },
      "dimensions": [{"field_id": "field_5a6ec752192eeb6840439cdc805562d7", "name": "Region", "description": ""}],
      "metrics": [
        {
          "metric_id": "margin",
          "name": "Margin",
          "description": "",
          "unit": "USD",
          "owner": "",
          "aliases": [],
          "kind": "derived_formula",
          "aggregation": "sum",
          "formula": "[field_c5f15f4afebb6fea090c24e4c512e819] - [field_e47903cfc8991562b807e71d09b39f7a]"
        }
      ]
    }
  },
  "replayed": false
}
```

After the save, `models` in the collection contains `{"model_id":"sm_a1b2c3d4e5f60123456789abcdef0123","latest_revision":1,"name":"Order margins","saved_at":"2026-11-29T15:45:00Z"}`. If the source file disappears, the collection keeps this summary, sets `capabilities.can_author` false, returns empty `dataset.dependencies` and `fields`, and uses `{"sample_rows":0,"key_field_ids":[],"dimensions":[],"metrics":[]}` for suggestions. The read still returns the stored model. Both report `{"status":"missing","code":"semantic_model_dependency_missing","message":"The dataset source is missing or cannot be read."}`.
