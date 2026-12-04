# Semantic Model Builder

Semantic Model Builder belongs in Data Model. An analyst starts with a durable Data Hub dataset, declares what one row represents, and saves business dimensions and metrics under a named version. Data Hub should offer a dataset-specific entry. Refine can route to the same destination when it has a verified saved-dataset identity for the displayed data.

| Phase | Owner and outcome | Acceptance and transfer |
| --- | --- | --- |
| 1. Save named revisions | Codex validates one durable source, its exact dependency identity, definition fields and metric expressions, and commits independent model versions. | The [API contract](../contracts/semantic_model_builder.md) passes disposable-database and restart tests. Codex activates one Gemini assignment. |
| 2. Author in Data Model | Gemini connects the dataset-scoped editor to the verified API. | An analyst can enter from Data Hub, validate, save, recover from errors and reopen a named revision. Gemini returns tests and a production build for Codex integration review. |
| 3. Build and check a star | Codex adds flat-file dimension derivation and explicit multi-source modeling through governed relationships. Gemini follows after API verification. | Reconcile source and modeled totals and prove typed key, join, fanout and dependency diagnostics. |
| 4. Import business definitions | Codex verifies structured glossary preview, matching and selective application. Gemini builds the review UI after verification. | Mapping conflicts and unmatched terms stay visible, and applying reviewed changes writes one deliberate revision. |
| 5. Use a pinned revision | Codex adds explicit revision selection and lineage in Analytics and AI Chat. Gemini connects the verified selection and provenance UI. | A metric agrees across both consumers, with clear provenance and drift behavior after a newer revision is saved. |

The named-revision API and dataset-scoped editor are implemented. Codex integration review of the editor remains paused at the [frontend review checkpoint](frontend_review_checkpoint.md). The [execution status](../status/project_execution_status.md) records current ownership and the user owns final browser acceptance. The [research proposal](../future/codex/semantic_model_builder_plan.md) contains product references.
