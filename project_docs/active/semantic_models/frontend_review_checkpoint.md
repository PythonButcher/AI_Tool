# Semantic Model Builder frontend review checkpoint

Gemini returned the frontend assignment with 40 focused tests and a clean production build. Codex source and integration review is paused.

Goal: Let a Devstream user choose a saved Data Hub dataset and validate, save, or reopen a named semantic model revision in Data Model.

## User Value

An analyst can name what each row represents, choose business dimensions and metrics, and return to an exact saved version. Data Hub takes the analyst directly to the selected dataset's model editor.

## Readiness Evidence

**Frontend Readiness**: `backend_contract_ready`

All four routes are mounted in the Flask app. The backend gate passed 96 builder, saved-dataset, Analytics query, relationship, and Business Object tests and four additional NLP chart tests. [The builder tests](../../../tests/test_semantic_model_builder.py) exercise source identity and drift, two models, historical reads in a new process, save replay, stale writes, and rollback. The API exposes single-source authoring and returns a readable unsupported state for a named dataset with saved relationships or additional members.

## Required Context

Read the [active gate](../active_gate/README.md), [execution status](../status/project_execution_status.md), [authorization](../status/phase_authorization.json), [frontend guardrail](../rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md), and [API contract and fixtures](../contracts/semantic_model_builder.md). The [original Gemini design brief](../../archive/semantic_model_builder_gemini_brief.md) provides historical scope for the returned editor.

## Scope And Target Files

- `frontend/frontend/src/components/layout/CanvasContainer.jsx` provides the existing Data Hub and Data Model mounts and destination navigation. Coordinate one dataset-scoped launch and the Data Model entry there.
- `frontend/frontend/src/features/database/DataHubWindow.jsx` provides the selected catalog row and its exact `dataset_id`. Add the modeling entry while preserving its existing actions.
- `frontend/frontend/src/features/data-model/SemanticModelBuilder.jsx` owns the editor and its server lifecycle.
- `frontend/frontend/src/features/data-model/SemanticModelBuilder.css` is available for builder-scoped design.
- `frontend/frontend/src/features/data-model/SemanticModelBuilder.test.jsx` proves the source identity, save and reopen flows, adjacent controls, and asynchronous cases.

**Required Change Coverage**: CanvasContainer.jsx, DataHubWindow.jsx, SemanticModelBuilder.jsx, and SemanticModelBuilder.test.jsx.

**Maximum Diff Lines**: 1000

**Inline Styles**: forbidden

**Async Mutation**: yes

**Preserved Controls**: Keep Data Hub details, Open dataset, and Remove, and make the Data Model relationship canvas and Business Objects reachable with their current state. Test: enter and leave the editor and assert these controls remain accessible and behave as before.

Refine shortcut routing has its own dependency. The existing Refine flow can retain a saved catalog record while showing a different derived source. The shortcut can follow when the displayed source and durable dataset record have a verified match. This assignment covers the direct Data Hub and Data Model entries. Star derivation, definition import, consumer selection, and backend changes have separate scope.

## Proven API Contract And Fixtures

Use the [route table](../contracts/semantic_model_builder.md#routes), [copy-ready response types](../contracts/semantic_model_builder.md#response-types), [error objects](../contracts/semantic_model_builder.md#error-responses), and [JSON fixtures](../contracts/semantic_model_builder.md#json-fixtures) as the exact contract. The examples include a ready empty collection, create body, committed definition, replay, and a stored model with missing dependencies.

- Start with the exact Data Hub `dataset_id`. Get the collection without calling dataset open. Display the returned dataset name, `dataset_revision` or legacy status, and `dependency_readiness`. Let Data Model direct the user to choose a dataset if there is no selected catalog ID.
- Use `capabilities.can_author`, `metric_kinds`, and `aggregations` with `fields[].field_id`. Suggestions are editable and sampled. Inputs for user formulas use bracketed field IDs in requests. The editor can present the corresponding field names.
- Validate with `expected_dataset_revision`, `expected_dependency`, and `definition`. Use each diagnostic's `path`, `severity`, `code`, and `message`. A valid result has a normalized definition. A warning alone still allows saving.
- Save with a `request_id` and the same validation inputs. Create omits both model fields. Append sends `model_id` and `expected_model_revision` together. A 201 commit and a 200 exact replay both return the specific stored `model`. A 500, 503, or ambiguous network failure leaves the same save request available for a user-triggered retry.
- List recent model identities through `models[].model_id` and `latest_revision`. Load a selected revision with the optional `revision` query. Show dependency drift on reopen. Use current server identity after a deliberate reload and revalidation. Keep an older revision readable without silently appending against a later one.

## Required Interaction And State

Give the selected dataset and revision a clear place in the editor. Make loading, empty, editing, validation, pending save, saved, missing, unavailable, conflict, and failed writes distinct. Provide an explicit way to return from the editor and recover the draft after a recoverable error. Keep server catalog, collection and model responses distinct from local draft edits. Key collection reads by dataset ID and model reads by dataset ID, model ID and selected revision. Refresh collection data after a committed save. Show an exact replay receipt even if later revisions exist and use a separate read to reconcile the latest server state.

Use the existing theme, keyboard access, focus visibility and accessible state announcements. Gemini chooses layout, responsive composition, field and formula interactions, accessible components, visual styling, and copy. Keep the selected dataset explicit when navigating between Data Hub and Data Model.

## Async Mutation Acceptance

**In-Flight Navigation**: Moving away during a save keeps the new destination responsive. Test: launch a deferred save then navigate and confirm a late receipt cannot take the user away or show a success for the new view.

**Concurrent Edits**: A submitted snapshot and its revision remain fixed through the response. Test: attempt a second save while the first is pending, then edit and save using the revision confirmed by the first receipt.

**Failure Retry**: A network, 500, or 503 failure preserves the draft and lets the user retry the exact body. Test: assert there is no automatic second submission and a manual retry uses the original request ID and body.

**Conflict Or Duplicate**: Repeated clicks submit once. A stale revision allows deliberate reopen or refresh while preserving edits. Test: assert one in-flight call, show the 409 state, then retry changed intent only after obtaining the new expected version and request ID.

**Identity And Unmount**: Requests belong to the selected dataset, model and revision. Test: resolve an earlier dataset or model request out of order and after unmount and assert no stale render or submission.

## Verification And Stop Point

Demonstrate Data Hub entry without activating the dataset, a valid draft becoming a saved revision, two named models, historical reopen after reload, and recovery from invalid or stale writes. Exercise both shared themes at desktop and compact widths and show keyboard use, focus, and preserved surrounding controls.

- Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand src/features/data-model/SemanticModelBuilder.test.jsx src/features/database/DataHubWindow.test.jsx src/features/data-model/BusinessObjectsPanel.test.jsx src/App.test.jsx`.
- Run `npm --prefix frontend/frontend run build`, `git diff --check`, and `git diff --name-only`.
- Run `python .gemini/skills/status-tracker-skill/scripts/update_status.py return --handoff semantic_model_builder.md --summary "Describe verified behavior and test/build results"`.

Return the exact changed files, command results, fixture and accessibility evidence, and any observed contract mismatch. Stop for Codex integration review. The user owns final browser acceptance.
