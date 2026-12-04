# AI Chat Business Workspace

AI Chat uses [model routing](../contracts/ai_chat_model_routing.md) for explanations, explicit deeper reasoning, and local execution of direct BI calculations. Model commentary stays distinct from verified numerical results.

The [active gate](../active_gate/README.md) controls current execution and [status](../status/project_execution_status.md) records verification and ownership.

The BI workspace supports grounded metric follow-ups, relative months and category comparisons. Requests such as “Compare Online and Retail revenue last month” apply both constraints to the same calculation. When the date field or category scope is ambiguous, the service asks for clarification or returns a specific unsupported result. The [response contract](../contracts/decision_objects.md) describes how results carry metric definitions, dimensions, filters and row counts.

Dashboard results must retain their source identity and filters. Stored snapshots are explicitly fixed results; dashboard slicers and a different active dataset must not silently recompute them. Draft selection and titles are editable; numerical changes require another backend execution. Multi-source work always uses the governed resolver.

Scope excludes Decision Intelligence, arbitrary dashboard agents, live sharing, scheduled refresh, cloud persistence, speculative causal explanation and ML Studio changes. Unsupported analysis requires clear guidance rather than invented results. No placeholder success states are needed.

Conversation management adds explicit new/reset actions, local transcript and draft storage, switching, rename and confirmed deletion. Each chat retains independent in-memory BI context. Starting or switching conversations interrupts client waiting and excludes stale responses. Restored transcripts preserve their original evidence while new analytical execution uses current selected data. Browser reload does not prove source continuity. This local-first feature has no server chat database or cross-device synchronization.

AI Chat opens in a right dock beside the workspace. Users can resize it by dragging the divider or using the arrow keys, expand it for more room, collapse it into the window dock, or move the same conversation to a separate window. The preferred width is stored locally. In a narrow workspace the chat uses the full available canvas width.
