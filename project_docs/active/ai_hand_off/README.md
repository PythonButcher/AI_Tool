# AI Hand-Off Map

This folder is only for active Codex-to-frontend-agent handoffs.

## Ownership

Codex is the Lead Orchestrator and owns the roadmap, active gate, backend truth and implementation, contracts, tests, architecture decisions, status documentation, handoff scope, integration review, cleanup planning, and final coordination.

Antigravity owns bounded frontend implementation, React/CSS, UI rendering, and frontend build work assigned by the current handoff unless the user explicitly authorizes Codex frontend edits in the current session. The user retains final browser-level acceptance.

## Active Handoffs And Goal Prompts

Consult [status](../status/project_execution_status.md) and the [sole gate](../active_gate/README.md) for current ownership.

Completed handoffs belong outside this active folder.

## Handoff Rule

Start from `project_docs/active/agent_harness/templates/ANTIGRAVITY_FRONTEND_HANDOFF_TEMPLATE.md` and remove every placeholder before activating a handoff.

When frontend work is needed, Codex must write a focused frontend-agent handoff that names the files to inspect, the backend truth, the acceptance behavior, the constraints, and the status-doc requirement.

Each active handoff starts with a clear `Goal:`. For a Gemini assignment, Codex shares the file path and waits for the user to run it in their designated Gemini desktop conversation and return the results. Codex must never dispatch the handoff through a CLI, headless process, API, or substitute agent. Follow the [frontend guardrail](../rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) for routing and attribution.

If the handoff is for a failed or incomplete frontend-agent implementation, replace the original assignment with a standalone repair handoff of at most 120 lines. Put `Goal:` first, then `REPAIR REQUIRED` and a short `Repair Blocker` section. Name the exact source file and handler, the response that owns each field, responses that omit it, one named regression test, and the return evidence. Do not retain the original long assignment beneath the repair instructions.

When Codex opens or updates an active frontend handoff, the final response should name or link the handoff file and tell the user which agent owns the next step. Do not paste the full `Goal:` prompt in chat unless the user explicitly asks for it.

Do not make the frontend agent infer backend truth from raw contracts. Do not let the frontend agent invent backend APIs or silently change product scope.

Each handoff must separate two things clearly. Non-negotiables are the goal, backend contract, required states, prohibited scope, regressions, and acceptance evidence. Creative latitude includes component composition, styling details, accessible interaction treatment, micro-interactions, and concise copy within the existing design system. Antigravity must ask Codex before changing a non-negotiable boundary, but does not need approval for choices inside the stated creative latitude.

## Task Sizing and Decomposition

Codex is responsible for decomposing frontend work before handing it off. A frontend handoff must be one independently reviewable work item: a cohesive set of related files (up to 12 target files so dedicated subcomponents, hooks, stylesheets, and tests do not have to be crammed into one file), one visible behavior, one API or state boundary, and a short acceptance list. Stylesheets (`*.css`) and test suites (`*.test.*`, `*.spec.*`, `test/*`) are excluded from the `Maximum Diff Lines` implementation budget (`25`–`2500` or `none`), and CSS custom-property bridges (`style={{ '--token': value }}`) are permitted so component readability, visual polish, and thorough test coverage never compete for lines. It must not combine a new UI surface, persistence integration, state migration, export behavior, and broad regression validation in one request.

If a request needs more than one independently reviewable work item, Codex must write the dependency order and issue only the first one. The frontend agent must stop before beginning an oversized or ambiguous request, report the blocking scope, and request a breakdown. The frontend agent must not silently delegate, broaden scope, or declare an oversized task complete without that communication.

Previous full handoff README was preserved at `project_docs/archive/superseded_active_2026_05_24/ai_hand_off_README_pre_map_cleanup_2026_05_24.md`.

## Agent Common Pitfalls

Frontend agents should review this checklist to prevent common handoff failures:
- **Mocked-Test Blindness & Live Servers**: Passing mocked tests does not guarantee the user can see or use the feature in their live browser. Always check which local dev and backend ports are actually listening, verify visual rendering in both dark and light themes, and explicitly state at the top of your return message if a local backend service must be started for interactive testing.
- **Hidden Entry Points & Offline Disappearance**: Make the handoff's primary feature visibly discoverable on the target screen rather than burying it behind an inconspicuous trigger, and keep the UI context and retry path clearly visible when a local backend service is offline.
- **Enterprise Visual Craft**: Align strictly with the host theme tokens, use crisp architectural geometry (`4px`–`12px` radii and hairline dividers), avoid pill-badge clutter and redundant nested outlines, and write clean multi-line JSX/CSS rather than compressing code.
- **Asynchronous Callbacks**: Always `await` parent callbacks that trigger network requests (e.g., `onRefresh`, `onSave`) before unblocking UI controls (`isSubmitting(false)`). Otherwise, controls are re-enabled while the UI is still stale.
- **Race Condition Guards**: When extracting data-fetching logic into a `useCallback`, always use a `useRef` fetch-counter to ignore stale responses. Do not remove old `isMounted` guards without replacing them with fetch-id checks.
- **Error Propagation**: Ensure data-fetching hooks actually `throw` errors if they fail so that awaiting components can handle them. Do not just `catch` and swallow them silently.
- **State Reconciliation**: When updating props to reconcile server version conflicts after an error, use a `useRef` to track the active ID so you don't accidentally reset the user's unsaved draft form values or hide the actionable error message.
- **Cleanliness Evidence**: Always check for trailing whitespace. If `git show --check HEAD` or `git diff --check` complains, you must strictly strip those trailing whitespaces from your working copy.
- **Strict Evidence Matching**: If the handoff specifies displaying exact server fields (like `version` or `validated_at`) or validating specific constraints (like rejecting duplicate fields), implement them exactly. Never skip a requirement.
- **Return Is Fail-Closed**: The governed return runs the full repository harness and rejects out-of-scope files, missing target changes, unsafe shrinkage on substantial files, static inline styles, whitespace errors, and an implementation diff larger than the handoff budget.
