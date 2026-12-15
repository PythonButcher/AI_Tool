# Agent Harness Blueprint

| Layer | Responsibility |
| --- | --- |
| Root instructions | Load a short set of durable boundaries and route agents by task. |
| Task context | Keep contracts beside their owners and load phase, history, or handoff records when relevant. |
| Defaults | Let the agent choose read depth, plan size, verification order, and reversible implementation details. |
| Enforcement | Check observable boundaries using structured inputs. Keep ownership and phase checks at the action or transition they govern. |
| Evidence | Verify the outcome with focused checks. Broaden when a shared contract, user path, or acceptance decision needs more proof. |

Add a rule when a concrete failure warrants it. Prefer a test that catches the failure over repeated reminders. Keep hooks read-only and give every denial an actionable reason. Document local commands and keep project-specific state out of reusable templates.
