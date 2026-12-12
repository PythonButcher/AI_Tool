# Agent Harness

[AGENTS.md](../../../AGENTS.md) defines repository-wide boundaries. [Codex run guidance](../codex_harness_engineering.md) gives defaults for choosing context and verification. The [blueprint](harness_blueprint.md) and [templates](templates/AGENTS_TEMPLATE.md) are reusable references.

[Documentation governance](../rules/DOCUMENTATION_GOVERNANCE.md) owns the active phase schema. [Frontend ownership and review](../rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) owns the handoff workflow.

| Need | Command |
| --- | --- |
| Validate harness and active records | `python .codex/hooks/agent_harness_check.py` |
| Also audit the phase baseline, allowed paths, and protected-file differences | `python .codex/hooks/agent_harness_check.py --phase-diff` |
| Run the validator, hook tests, and whitespace check together | `python .codex/hooks/ci_harness_check.py` |

See [hooks](hooks.md) for when each check runs and how to configure the optional mutation hook.
