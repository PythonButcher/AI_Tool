> Historical reference. Gemini returned the editor. The [Codex review checkpoint](../active/semantic_models/frontend_review_checkpoint.md) tracks pending integration review.

Goal: Let a Devstream user create, validate, save, and reopen a named semantic model revision from a selected Data Hub dataset.

This is the design brief for the future Gemini assignment. Codex will activate the bounded handoff after verifying the API and will supply the actual contract, representative payloads, supported dataset cases, and focused target files.

## User experience

The model builder lives in Data Model. A user can reach it there and from a dataset in Data Hub. A Refine shortcut can point to the same destination when it has a durable dataset identity. The user can tell which dataset and revision they are modeling, what one row represents, which fields are dimensions, how a metric is defined, and whether the model is ready to save. An existing named model can be opened and a revised definition can be saved without losing the earlier revision. Existing Data Model relationships, Business Objects, and Data Hub open behavior remain available.

Aim for an original, enterprise-ready Devstream experience. Dense information should stay readable, the primary action should be clear, and both shared themes should feel deliberate. Gemini chooses the information layout, interaction patterns, visual treatment, components, and accessibility implementation. The first assignment should hold together on desktop and compact widths and work with a keyboard.

## Facts the interface must honor

- Use the server's exact dataset, model, revision, field, and capability identifiers. The dataset and model versions are distinct. Display only the model modes and options confirmed by the contract.
- Inferred fields and model suggestions are editable starting points. Report validation errors alongside their relevant field or model section, including stale or unavailable data. Make the difference between an unsaved draft, a validated draft, and a committed model revision visible.
- Show usable empty, loading, save-pending, saved, unavailable, stale-version, and failed-write states. Retain edits on recoverable failures, prevent duplicate saves, protect against late responses when the selected dataset changes, and acknowledge success only after the server confirms persistence.
- The first assignment uses single-source authoring. Flat-file star generation, structured business definition import, and Analytics or AI Chat model selection get their own bounded assignments when their backend contracts are ready.

## Evidence and return

Demonstrate opening a selected Data Hub dataset, authoring a valid model, saving and reopening it after reload, switching between two models on that dataset, and recovering from a validation or revision conflict. Cover light and dark themes, desktop and compact widths, keyboard navigation, visible focus, and preserved surrounding Data Model controls. Return changed-file and focused test/build evidence to Codex through the repository handoff process. Codex reviews integration and the user owns the browser decision.
