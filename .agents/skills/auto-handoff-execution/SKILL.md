---
name: auto-handoff-execution
description: Validate and execute AI Tool's current bounded Antigravity handoff when the user asks to read, take over, resume, or execute a handoff Markdown file.
---

# Auto Handoff Execution

1. **Read Governing Context**: Read `AGENTS.md`, `project_docs/active/status/project_execution_status.md`, `project_docs/active/status/phase_authorization.json`, `project_docs/active/ai_hand_off/README.md`, and `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md`.
2. **Verify Handoff Readiness**: Run `python .gemini/skills/status-tracker-skill/scripts/update_status.py check`. Do not edit frontend source unless the check confirms Antigravity ownership, `Frontend Readiness` of `backend_contract_ready` or `frontend_repair_only`, and exactly one non-README active handoff.
3. **Adopt The Bounded Contract**: Read the active handoff and adopt its `Goal:` as the complete task. Treat target files, proven API contracts, fixtures, UI states, state ownership, non-negotiables, acceptance checks, and stop point as authoritative.
   - For **Async Mutation**: `yes`, implement and test every **Async Mutation Acceptance** case with controlled pending and failed responses, using synchronous `useRef` locks and monotonic request sequence guards plus `AbortController` cleanup on unmount. Prove the **Preserved Controls** assertion after the new state transitions.
   - For `REPAIR REQUIRED`, use only the current short repair handoff. Locate **Observed Source**, confirm **Expected Contract**, write the **Regression Test** so it fails first, then fix the source so server-owned fields survive every response type involved.
4. **Build Robust, Readable Components**:
   - Write clean, well-structured, multi-line React components, hooks, and CSS. Never compress JSX or CSS into dense one-liners; stylesheets (`*.css`) and test files (`*.test.*`, `*.spec.*`, `test/*`) are excluded from `Maximum Diff Lines`, and CSS custom-property bridges (`style={{ '--token': value }}`) are allowed when `Inline Styles` is `forbidden`.
   - Use reviewable editor operations only. Never use Python, PowerShell, shell redirection, or bulk-rewrite commands to edit source, and never use `git checkout`, `git restore`, or `git reset` to recover a file. If any target becomes empty or unexpectedly shrinks, stop immediately, preserve the worktree, and report the incident.
5. **Enforce Enterprise Visual & UX Standards**:
   - Align strictly with the application's existing CSS custom properties and theme tokens across both **dark** and **light** modes.
   - Use crisp, cohesive architectural geometry (`4px`–`12px` corner radii, subtle hairline dividers, clear typographic hierarchy). Avoid pill-shaped badge clutter and redundant nested card outlines unless part of an established component pattern.
   - **Make the feature immediately discoverable**: Do not bury the primary user-facing feature of a handoff behind an inconspicuous trigger unless explicitly directed. When a local backend service is offline or unreachable, keep the feature's entry point and context clearly visible with actionable status and retry controls rather than hiding the UI silently.
   - Verify z-index stacking, keyboard focus rings, Escape/outside-click dismissal, and layout fit across desktop (`1440px`) and narrow viewports (`390px`, `320px`).
6. **Verify Tests, Build, AND Live Environment**:
   - Run the handoff's focused test suite and production build.
   - Mocked unit or E2E tests do not replace live reality: check which local dev and backend servers/ports are actually listening, and visually inspect or verify the rendered UI in both themes.
   - Browser acceptance remains with the user. If a required local backend service is not currently running on the machine, state that clearly at the top of your completion response along with the exact command to start it so the user never opens the browser to an unexplained offline state.
7. **Return Control Cleanly**: Run `python .gemini/skills/status-tracker-skill/scripts/update_status.py return --handoff HANDOFF_FILE --summary "CONCISE EVIDENCE"`. Lead your response with the plain-English `User Value` outcome (plus any local server start note if offline), followed by changed files, exact verification results, and any contract mismatch. If the return script rejects, stop and report the exact rejection without bulk rewrites.
