# Frontend Ownership and Review

## Ownership

Codex needs explicit user authorization in the current session to implement browser-visible changes. The current status names the frontend owner for phase work. The user owns final browser acceptance and discusses it in chat.

For a Gemini assignment, prepare the bounded Markdown handoff and give the user its path. The user starts it in their designated Gemini desktop conversation and returns the evidence. Keep that assignment in the designated session. Do not launch Gemini CLI, Antigravity CLI, headless or API sessions, or a substitute agent. Confirm the source of a return before attributing it to Gemini.

## Handoff

Confirm the frontend gap and backend readiness from source and the relevant contract. Use the [handoff template](../agent_harness/templates/ANTIGRAVITY_FRONTEND_HANDOFF_TEMPLATE.md) to state the user outcome, target files, required contract, acceptance evidence, and return point. Give the implementer discretion over UI details that stay within the assignment.

## Review

Review the changed user path against its contract and preserved behavior. For async mutations, inspect the applicable acceptance assertions and tests, including navigation, concurrent edits, retry, conflicts, and identity changes. Use test and build evidence from the returned revision when it answers the review question. Run additional checks when the evidence is missing or inconclusive.

If repair is needed, give the designated owner a bounded handoff that names the blocker and evidence needed. If the user accepts a return despite a finding, record their decision and any known limitation. Report the next owner when the review changes the gate.
