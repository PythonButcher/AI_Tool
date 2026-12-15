> Historical reference. The named-revision backend assignment was delivered. See the [current roadmap](../active/semantic_models/README.md).

Goal: Save, validate, and reopen named semantic model revisions against a selected Data Hub dataset.

## Authorization and first action

Begin implementation now in the existing local AI_Tool checkout. The user's November 29 direction authorizes this separate Codex chat to implement the first backend phase and directs Gemini to own the UI. Read [the roadmap](../active/semantic_models/README.md), [repository rules](../../AGENTS.md), [current status](../active/status/project_execution_status.md), [authorization](../active/status/phase_authorization.json), [the active gate](../active/active_gate/README.md), and [saved dataset behavior](../active/saved_datasets/README.md). Follow the project-doc-governance and active-gate-governance skills. Preserve any pending user browser decisions in status as their own entries. Activate only this backend phase, record the explicit authorization and target path boundary, and create a durable active roadmap and working API contract before mutating source. Keep Codex frontend authorization off for this assignment.

## Target and working contract

Use the data hub route and app registration, SQLite migration boundary, saved-dataset and source repositories, semantic authoring and metric resolver services, and focused tests. Inspect `backend/routes/datahub_routes.py`, `backend/app.py`, `backend/db/backend_db.py`, `backend/repositories/saved_dataset_repository.py`, `backend/services/saved_datasets.py`, `backend/services/semantic_model.py`, and `backend/services/metric_resolver.py`. Introduce a focused repository or service only where the new revision contract needs it. Read named definitions and exact dependency fingerprints without activating a workspace or mutating a process-wide model.

Use `/api/datahub/datasets/<dataset_id>/semantic-models` as the proposed dataset-scoped route family. Confirm the route shapes against source and write the implemented contract with request, response, and error fixtures before the Gemini handoff.

| Action | Scope and minimum contract |
| --- | --- |
| List | `GET` the collection. Return `dataset`, `capabilities`, and `models`. Include stable field references, types, and available inference suggestions in a bounded authoring context. Empty collections are usable. |
| Read | `GET /<model_id>` with optional `revision`. Return the exact `model` revision and current dependency readiness. Scope every lookup to its owning dataset. |
| Validate | `POST /validate` with `expected_dataset_revision` and `definition`. Return `valid`, normalized definition, and structured diagnostics with code, severity, message and field path. Validation checks the same identities and rules as save and has no mutation side effects. |
| Save | `POST` the collection with `request_id`, `expected_dataset_revision`, and `definition`. Append only with `model_id` and `expected_model_revision`. Recheck dependencies and the definition at commit, return `model` and `replayed`, and bind request IDs to exact intent. |

The dataset anchor includes `dataset_id`, nullable `dataset_revision` for legacy catalog rows, and verified source IDs, fingerprints, and schema versions. A first definition has a name, optional description, fact grain and key fields, dimensions, and supported metrics with stable field references and descriptive metadata. Keep app-derived metrics suggestions editable and treat existing safe expression and aggregation rules as executable authority. Define unsupported, missing, stale, blocked, malformed, and validation failure responses explicitly. Avoid returning raw key diagnostics, private locators, or cross-resource records. Source data, the selected dataset, and existing consumer semantics stay independent of a model save.

## Acceptance and verification

Use a disposable isolated database and durable source fixtures. Prove two named models on one dataset, distinct model revisions, reopen by identity after restart, exact save replay, mismatched retry conflicts, stale dataset and model versions, missing or changed dependencies, invalid fields and expressions, and isolation across datasets. Exercise a current named dataset and a supported legacy catalog dependency. Check one failed save leaves no partial revision. Make single-source capability explicit and use accurate diagnostics for cases awaiting a multi-source contract.

Run the new focused route and service tests together with `python -m pytest -q tests/test_saved_datasets.py tests/test_analytics_query.py tests/test_relationship_execution.py tests/test_business_objects.py` using the repository Python path. Compile modified Python modules and run `python .codex/hooks/ci_harness_check.py` and `git diff --check`. Targeted tests may use a narrower loop during implementation.

## Control return

After passing backend verification, prepare and activate one bounded Gemini frontend handoff in `project_docs/active/ai_hand_off/` using the [design brief](semantic_model_builder_gemini_brief.md), actual route fixtures, readiness evidence, exact target files, and the repository frontend return process. Give Gemini the required facts, observable outcomes, and ownership edges. Gemini chooses the interaction and visual design. Stop at that ownership handoff and report it in chat. Final browser acceptance belongs to the user.
