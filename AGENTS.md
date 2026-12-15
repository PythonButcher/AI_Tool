# Datastream Agent Rules

## Boundaries

- Follow the user's requested scope. Preserve unrelated work and leave every `GEMINI.md` untouched. Use `apply_patch` for source and documentation edits. If an edit unexpectedly truncates a file, stop and preserve the worktree for recovery.
- Codex owns backend, contracts, documentation, and integration review. Browser-visible implementation and browser tool use require explicit user authorization. The user owns final browser acceptance.
- When the user assigns work to Gemini, provide a bounded Markdown handoff for their designated desktop conversation. The user starts it and brings back the result. Use the [frontend ownership rules](project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) for handoffs and review.

## Context by task

| Task | Start with |
| --- | --- |
| Scoped fix, review, or maintenance | Affected source and tests. Use the [project index](project_docs/INDEX.md) to find a contract or product decision when needed. |
| Current phase or ownership change | [Status](project_docs/active/status/project_execution_status.md), [authorization](project_docs/active/status/phase_authorization.json), and the [active gate](project_docs/active/active_gate/README.md). |
| Harness or workflow changes | [Run guidance](project_docs/active/codex_harness_engineering.md) and the [harness map](project_docs/active/agent_harness/README.md). |

## Execution and evidence

- Resolve reversible choices and carry authorized work through verification. Batch independent work, expand investigation when evidence warrants it, and use a plan when coordination or risk makes one worthwhile.
- Verify the changed behavior through its normal entry point when practical. Start with focused tests or source checks. Add build or integration checks when they cover a real failure mode or an acceptance requirement.
- Run `python .codex/hooks/agent_harness_check.py` for rule or navigation changes, or `python .codex/hooks/ci_harness_check.py` for hook code changes. For phase scope validation, use `python .codex/hooks/agent_harness_check.py --phase-diff`. Check patch whitespace with `git diff --check`.

## Phase coordination

A direct request to start or resume a named phase authorizes that phase. Record it before implementation and use the sole active gate for the current outcome, scope, evidence, and owner. Keep moving through authorized Codex-owned work. When the gate or owner changes, update the affected records and report who acts next. Scoped maintenance can proceed under the user's direct request without opening or advancing a product phase. See [documentation governance](project_docs/active/rules/DOCUMENTATION_GOVERNANCE.md) for the phase format.
