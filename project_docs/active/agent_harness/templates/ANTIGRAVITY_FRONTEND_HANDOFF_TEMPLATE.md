# [Slice Name] — Antigravity Frontend Handoff

Goal: [State one independently reviewable user outcome for one React slice.]

## User Value

[In one or two plain-English sentences, say what the user will see or be able to do when this slice is finished, then what remains unavailable. Do not use API names, file paths, or implementation terms here.]

## Readiness Evidence

**Frontend Readiness**: `[backend_contract_ready | frontend_repair_only]`

[Cite focused backend evidence. For a repair, replace the original handoff with a standalone handoff of at most 120 lines. Keep `Goal:` first, then add `REPAIR REQUIRED` and `## Repair Blocker` near the top. Include the four exact fields below; do not append a repair paragraph to the original large assignment.]

Repair-only fields:

**Observed Source**: [Exact file and handler/prop or state transition that fails.]

**Expected Contract**: [Exact response field, owning endpoint, and the UI invariant; name response types that do not contain the field.]

**Regression Test**: `[frontend test path]` — `[exact test title]`; [deferred request or user action and observable assertion].

**Return Evidence**: [Focused test command, build command, and source lines to show on return.]

## Required Context

- Active gate: `project_docs/active/active_gate/README.md`
- Execution status: `project_docs/active/status/project_execution_status.md`
- Authorization record: `project_docs/active/status/phase_authorization.json`
- Frontend guardrail: `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md`
- Contract: `[exact active contract path]`
- Source evidence: `[small exact path list]`

Remove placeholders and unrelated references before issuing the handoff.

## Scope And Target Files

This handoff covers `[one view or cohesive component workflow]` and one coherent API or state boundary. List dedicated subcomponent, hook, and stylesheet files (up to 12 targets) when decomposition improves readability and maintainability rather than forcing everything into a single file.

Target files:

- `[exact React source path]`
- `[optional extracted subcomponent or hook path]`
- `[exact paired stylesheet path]`
- `[exact focused test path]`

**Required Change Coverage**: `[all target files | only the named required subset]`

**Maximum Diff Lines**: `[25-2500 or none — counts implementation JS/TS/JSX/TSX only; stylesheets and test files are excluded]`

**Inline Styles**: `[forbidden (CSS custom-property bridges like '--token' remain permitted) | allowed only for named dynamic values]`

**Async Mutation**: `[yes | no]`

**Preserved Controls**: [Name the existing controls this slice must keep visible and functional, including relevant widths or states. Test: name the focused render or interaction assertion.]

Declare yes whenever this slice starts, saves, deletes, submits, or retries a request. For yes, complete every field in Async Mutation Acceptance with an expected user-visible outcome and a named focused test assertion. If a case cannot occur, say why and name a test proving the control or state makes it impossible. The repository harness rejects omitted or placeholder fields.

Excluded files and behavior:

- `[adjacent UI or API work]`
- Backend, contracts, authorization, gate, readiness, persistence, and browser acceptance.

If the outcome requires another independent view, persistence migration, export path, or broad API-client rewrite, stop and return the scope mismatch to Codex.

## Proven API Contract

State every endpoint's method, path, path/query parameters, headers, request body, success status, success response, and applicable safe error responses. Include copy-ready TypeScript for exact enums, nullability, request, success, and error types. Do not use prose in place of interfaces and do not invent server behavior.

## Representative JSON Fixtures

Provide exact, realistic JSON for:

- Success with representative data.
- Empty success.
- Every applicable validation, permission, not-found, conflict, and server error.

Fixtures must match the proven backend response and TypeScript types exactly.

## Required UI States

Provide a compact wireframe or precise layout description for:

- **Visible Placement & Entry Point**: State where the primary feature lives so it is immediately discoverable on the target screen (not buried behind an inconspicuous control unless explicitly intended).
- **Service-Offline / Unreachable State**: Keep the feature's context and entry point visibly understandable with an explicit retry action when a local backend service is stopped.
- Loading, including disabled actions or skeleton placement.
- Empty, including helpful copy and the available action.
- Error, including safe message placement and retry behavior.
- Success, including primary, secondary, and danger actions.
- Form validation and asynchronous pending state when applicable.
- Conflict or stale-data reconciliation when applicable.

## State Ownership

Server state: name query keys, mutations, invalidation/update timing, and retry rules. Do not copy API records into local state.

Local UI state: name only ephemeral state such as open panels, unsaved form fields, or local selections.

URL state: name bookmarkable filters, tabs, or pagination parameters plus defaults, invalid values, and back/forward behavior.

Asynchronous job state: name polling, cancellation, terminal states, stale-response guards, and which server fields remain authoritative.

## Async Mutation Acceptance

Include this section when **Async Mutation** is yes. Use one line per field, each containing `Test:` and the exact assertion the focused test will make.

**In-Flight Navigation**: [What happens when the user leaves or changes stage while a request is unresolved. Test: deferred response and navigation assertion.]

**Concurrent Edits**: [How a second edit or action waits for the first response and uses current server identity or revision. Test: order and payload assertion.]

**Failure Retry**: [What remains visible after network/server failure and whether retry requires user action. Test: advance timers and assert request count, local state, and retry.]

**Conflict Or Duplicate**: [How 409, stale revision, or duplicate submission is handled without silent overwrite. Test: controlled response and request count.]

**Identity And Unmount**: [What happens to timers and late responses after identity change or unmount. Test: deferred response and no stale update/request.]

## Non-Negotiables

- Use the exact API contract, fixtures, state boundaries, and target files.
- Render all required states with accessible names, keyboard behavior, visible focus, pending protection, and announced errors.
- Never infer authorization, identity, permissions, or hidden records on the client.
- Do not modify backend, active gate, authorization, readiness, contracts, or any `GEMINI.md` file.
- Use reviewable editor operations only. Never bulk-rewrite source or use Git restore/reset commands. If a target becomes empty or unexpectedly smaller, stop and return the incident without attempting reconstruction.
- Preserve existing AI Chat and data-workspace behavior outside the slice.

## Creative Latitude

Antigravity may choose component decomposition, spacing, typography, restrained motion, accessible control treatment, micro-interactions, and concise copy within the existing design system when those choices preserve the contract and required hierarchy. Favor cohesive enterprise UI aligned with the host theme tokens across both dark and light modes, clean architectural radii and hairline dividers, and zero pill-badge clutter or redundant nested outlines. Write clean, multi-line JSX and CSS rather than compressing code to save lines.

## Acceptance Checklist

- [ ] The exact success and empty payloads render correctly.
- [ ] Loading, empty, error, success, validation, pending, service-offline, and applicable conflict states are covered and visibly discoverable.
- [ ] Server, local, URL, and asynchronous state remain explicitly separated.
- [ ] Accessible names, keyboard interaction, focus, duplicate-submit prevention, z-index layering, and error announcements are verified across desktop and mobile widths in both dark and light themes.
- [ ] No excluded path or undocumented backend assumption was added.
- [ ] For async mutations, every Async Mutation Acceptance scenario has a focused test with the stated assertion; a passing suite alone does not prove coverage.
- [ ] Every Preserved Controls assertion passes; check visibility and interaction after the new state transitions.
- [ ] Live local ports were checked so any stopped backend dependency is reported clearly to the user on return.

## Verification And Stop Point

Run:

- `[exact focused frontend test command]`
- `npm --prefix frontend/frontend run build`
- `git diff --check`
- `git diff --name-only`
- `python .gemini/skills/status-tracker-skill/scripts/update_status.py return --handoff HANDOFF_FILE --summary "CONCISE EVIDENCE"`

The governed return command supports up to 12 modular target files, excludes stylesheets (`*.css`) and test suites (`*.test.*`, `*.spec.*`, `test/*`) from the implementation diff budget, and permits CSS custom-property bridges (`style={{ '--token': value }}`), while rejecting missing or empty targets, suspicious shrinkage, out-of-scope frontend files, missing required changes, static inline styles, whitespace errors, and a return with no durable source diff. Return the plain-English user outcome (plus any stopped local backend start command), the exact changed-file list, each command and exit result, and any contract mismatch, then stop for Codex review. Do not begin adjacent work or claim browser acceptance.

For a repair return, quote the exact named regression test result and identify the final source lines where the contract field enters state, survives other response types, and controls the action. A passing suite without that named test is not a repair return.
