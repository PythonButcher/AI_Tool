# Codex Run Guidance

Choose the workflow that fits the request. For a scoped change, start with the entry point, nearby tests, and any contract the change touches. Use [the project index](../INDEX.md) to locate them. For a phase or handoff, use the [active status](status/project_execution_status.md) and the records it points to.

| Situation | Default |
| --- | --- |
| Small, reversible change | Inspect, edit, and verify directly. |
| Independent reads or checks | Batch them. Keep output focused on evidence needed for the next decision. |
| Cross-cutting or uncertain change | Identify the shared boundaries and acceptance evidence. Use a short plan if it helps coordinate work. |
| Failure or conflicting evidence | Diagnose the cause, change the diagnostic when a retry adds little, and keep working on independent parts. Resolve conflicts that affect the work before relying on the disputed record. |
| Verification | Start with the smallest reliable check. Broaden for shared contracts, integration risks, or explicit acceptance criteria. Reuse current evidence when it covers the same revision and behavior. |

Report the result, verification, and any unresolved limit. Update phase records when the work changes the gate or ownership. See the [harness map](agent_harness/README.md) for validator commands.
