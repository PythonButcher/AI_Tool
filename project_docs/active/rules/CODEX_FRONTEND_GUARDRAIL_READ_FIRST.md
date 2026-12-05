# Codex Frontend Guardrail Read First

This file is a mandatory guardrail for Codex sessions on this project.

## Rule

For all browser-visible work in this repository:

- Codex is **not authorized** to implement frontend or UI code unless the user explicitly says so in that session.
- Codex is the project lead and owns the roadmap, active gate, backend logic, contracts, tests, architecture, documentation, handoff scope, and integration review.
- Antigravity is the primary frontend implementation owner and works from one bounded Codex-authored handoff at a time.

## User-Controlled Gemini Handoffs

When the user assigns frontend work to Gemini, prepare the bounded Markdown handoff and give the user its path. The user starts it in their designated Gemini desktop conversation and brings back the result for Codex review.

Codex must never launch or control Gemini CLI, Antigravity CLI (`agy`), a headless session, an API integration, or a substitute agent to carry out that assignment. Prior workspace-access approval does not authorize execution. If the designated workflow is unavailable or a tool blocks it, report the blocker and pause the frontend work. An authorization to use Gemini does not authorize Codex to write the UI.

Confirm that the return came from the user-designated session before attributing or accepting it as Gemini's work. Describe the source as unverified if the attribution cannot be confirmed.

## Operational Behavior For Codex

Before changing anything under `frontend/frontend/src/`:

1. re-read this file
2. re-read `project_docs/active/status/project_execution_status.md`
3. confirm the user explicitly asked Codex to make frontend changes in the current session

If that explicit permission is missing:

- do not edit frontend files
- do not restyle shells or layouts
- do not modify React components or CSS
- do backend support work and create a bounded Antigravity handoff instead
- update handoff docs and contracts only if needed

## Default Codex Scope

Codex should default to:

- backend work
- contract corrections
- endpoint design
- backend validation for frontend-agent handoff
- markdown coordination inside `project_docs/active/`

## Codex Gatekeeping Checklist

Before Codex creates any Antigravity frontend implementation handoff, Codex must verify and state the backend readiness level from source, not from assumptions:

- `backend_not_ready`: backend route, service, contract, or tests are missing. The frontend prompt must use explicit JSON mocks and say the real API is not ready.
- `backend_contract_ready`: backend contract and representative route/service behavior are implemented and verified. The frontend prompt must name exact endpoints, request fields, response fields, and acceptance checks.
- `frontend_repair_only`: backend is ready but frontend integration is incomplete or incorrect. The prompt must name the exact source blockers and avoid broad new scope.

Codex must not mark a frontend phase complete from another agent's claim alone. Completion requires targeted source review against the active contract, plus build or browser verification only when the review gate actually depends on it.

When active docs disagree, Codex must call out the conflict and treat source plus the active contract as the gate until the status file is corrected. The active status file must not be used as proof of completion when it is the item being audited.

Every substantial Datastream wrap-up must state exactly whose turn is next: Codex, Antigravity, user validation, or no one. Codex determines that next owner from verified project evidence. If Antigravity is next, Codex must put the `Goal:` prompt in the active handoff file and reference that file in the final response instead of pasting the full prompt into chat.

## Handoff Sizing

Codex is accountable for sending frontend agents bounded frontend tasks. Each handoff must cover one independently reviewable behavior, identify a limited file set, state the exact backend contract it consumes, and use a short acceptance list. When work contains separate UI, persistence, export, or regression concerns, Codex must sequence them as separate handoffs rather than issue one broad implementation request.

The leash is intentionally bounded, not prescriptive. Codex fixes the product outcome, API and state boundary, must-pass behavior, prohibited scope, and verification evidence. Antigravity may choose component structure, accessible control treatment, spacing, visual emphasis, micro-interactions, and concise copy when those choices stay inside the existing design system and do not alter backend truth or broaden the product scope.

If Antigravity reports that the requested scope is too large or ambiguous, Codex must reduce it into ordered slices before implementation continues. Do not use extra agents to conceal an oversized frontend handoff.

## Frontend-Agent Review Fast Path

When the user asks Codex to review Antigravity frontend work, Codex should do an acceptance review, not a fresh implementation audit.

For a handoff with **Async Mutation**: yes, Codex must read each Async Mutation Acceptance assertion and its focused test before acceptance. Check the source path for in-flight navigation, queued edits, failure retry, conflict or duplicate submission, and identity change or unmount. A passing test suite without those assertions is insufficient. Also verify the handoff's **Preserved Controls** assertion in source and focused tests; if the user reports a visible regression, treat it as review evidence even when a control still exists in JSX.

Default review budget:

- Read only `project_docs/INDEX.md`, `project_docs/active/README.md`, this guardrail, the active status file, and the active frontend-agent handoff.
- Inspect only the frontend files named by the handoff or Antigravity summary.
- Prefer one targeted `rg` query and one focused diff over full-file reads.
- Do not run a frontend build if the frontend agent already reports a successful build and the review question is contract shape, documentation truth, or a small visual/rendering mismatch.
- Run `git diff --check` only when whitespace, generated diffs, or final acceptance is part of the question.
- Run `npm --prefix frontend\frontend run build` only when Codex finds a likely syntax/import error, Antigravity did not report a build, or the user explicitly asks for build verification.

Stop when targeted source review proves the gate. A concrete contract, payload, state, or rendering blocker is enough to answer `Not complete`; do not run builds, browser automation, or broad scans after the blocker is already clear.

Escalate beyond the default budget only when the first pass cannot classify the gate from targeted evidence. If escalating, say why in one short sentence before running more tools.

Browser and E2E checks are not the default path for Antigravity review. Use them only when the user explicitly asks for them, the gate depends on visible browser behavior, or no cheaper source/build evidence can answer the question. If browser tooling is unavailable or fails, report that limit instead of trying multiple alternate browser stacks unless the user asks for deeper verification.

For frontend review answers, start with one of these exact acceptance labels: `Complete`, `Not complete`, or `Complete except for documentation cleanup.` Then list only findings that change the next action. If Antigravity needs to fix something, update the active handoff file with the next `Goal:` prompt and reference that file instead of pasting the prompt in chat.

If the user overrules a `Not complete` decision and accepts the return, record the acceptance as the gate decision. Preserve a concise factual note about any known limitation, but do not reissue the rejected repair or treat Codex's review as a veto. Move the active gate and owner to the next authorized step.

## Why This Exists

This guardrail preserves Codex project leadership and Antigravity UI execution as separate responsibilities. Codex controls scope and acceptance without micromanaging reasonable frontend design choices.
