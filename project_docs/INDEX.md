# Datastream Documentation Map

Give Codex and frontend agents a map, not a 1000 page instruction manual.

This is the top-level routing file. Use it to find the smallest current document needed for the task. Do not scan every Markdown file.

## First Reads

| Order | File | Why |
| --- | --- | --- |
| 1 | `project_docs/active/README.md` | Active navigation and scan rules |
| 2 | `project_docs/active/status/project_execution_status.md` | Short current truth |
| 3 | `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md` | Codex/Antigravity ownership |

## Current Work Map

| Need | Read |
| --- | --- |
| Check concise current status | `project_docs/active/status/project_execution_status.md` |
| Check implementation authorization | `project_docs/active/status/phase_authorization.json` |
| Work on the current project gate | `project_docs/active/active_gate/README.md` |
| Infer the primary table of a data model | [Primary table inference roadmap](active/primary_table_inference.md) |
| Run the local Hub and Reader Workspace | [Datastream Windows startup](active/datastream_windows_startup.md) |
| Understand private publishing and reader access | [Publishing Portal snapshot contract](active/contracts/publishing_portal_table_snapshot.md) |
| Build or read private report packages | [Publishing Portal reports contract](active/contracts/publishing_portal_reports.md) |
| Compare possible next work | [Next-work options](active/future/next_work_options.md) |
| Save and reopen working datasets | `project_docs/active/saved_datasets/README.md` |
| Build and version semantic models | `project_docs/active/semantic_models/README.md` |
| Find data tools and review missing UI capabilities | `project_docs/active/reviews/devstream_ui_workflow_inventory.md` |
| Implement Analytics | `project_docs/active/analytics/README.md` |
| Implement configurable Business Objects in Data Model | `project_docs/active/business_objects/README.md` |
| Improve the AI Chat business workspace | `project_docs/active/ai_chat/README.md` |
| Review the active ML Studio roadmap | `project_docs/active/ml_studio/README.md` |
| Review ML Studio implementation and supported boundaries | `project_docs/active/contracts/ml_studio.md` and `project_docs/active/status/project_execution_status.md` |
| Review retired product and roadmap decisions | `project_docs/archive/README.md`, only when historical context is needed |
| Review the completed data and backend roadmap | `project_docs/archive/multiple_data_sources_implementation_plan_completed.md` only when historical context is needed |
| Review completed AI Chat rollout history | `project_docs/archive/ai_chat_decision_output_unification_rollout_completed.md` only when historical context is needed |
| Work on backend/frontend contracts | `project_docs/active/contracts/decision_objects.md` |
| Work on multiple-source workspace contracts | `project_docs/active/contracts/multiple_data_source_workspace.md` |
| Work on PostgreSQL imports and saved models | `project_docs/active/contracts/postgres_workspace.md` |
| Work on governed source relationships | `project_docs/active/contracts/multiple_data_source_relationships.md` |
| Work on dashboard canvas local state | `project_docs/active/contracts/dashboard_canvas_state.md` |
| Work on dataset governance and lineage | `project_docs/active/contracts/data_catalog_lineage.md` |
| Prepare or review frontend-agent handoffs | `project_docs/active/ai_hand_off/README.md` |
| Review deferred planning | `project_docs/active/future/README.md` |
| Keep Codex runs efficient | `project_docs/active/codex_harness_engineering.md` |
| Improve or reuse the agent harness | `project_docs/active/agent_harness/README.md` |
| Review documentation authority and lifecycle rules | `project_docs/active/rules/DOCUMENTATION_GOVERNANCE.md` |
| Run Agent Council workflow | `project_docs/active/agent_council/README.md` |
| Find old status or superseded plans | `project_docs/archive/superseded_active_2026_05_24/` |

## Current Product Truth

AI Chat is a BI-first NLP workspace. Existing grounded answers, semantic-model reasoning, tables, charts, conversational exploration, artifact inspection, and BI exports must remain.

Decision Intelligence output has been removed from the AI Chat product path. Isolated backend services remain for compatibility only and must not be treated as active UI scope.

Datastream Hub provides local sign-in and role-based app access. The Reader Workspace opens Slipstream and the Publishing Portal and includes browser-local notes and follow-ups. See [execution status](active/status/project_execution_status.md) for current verification and open decisions.

## Ownership

| Agent | Owns |
| --- | --- |
| Codex | Lead Orchestrator. Owns roadmap, active gates, backend truth and implementation, contracts, tests, architecture, documentation, handoff scope, integration review, and next-owner decisions. |
| Antigravity | Primary UI implementer by default, working from one bounded Codex-authored handoff at a time. |
| User | Owns product direction and final browser-level acceptance. |

Codex must not edit frontend files unless the user explicitly authorizes Codex frontend edits in the current session.

Codex manages the current gate for the broader Datastream platform and AI Chat. After substantial work, Codex states whether backend work, an Antigravity UI handoff, Codex integration review, or user verification is required next. Do not make the user infer who acts next.

## Do Not Do This

Do not scan `project_docs/archive/` unless this map or the user asks for historical context.

Do not treat archived or completed files as active plans.

Do not restart the old standalone Phase 4 dataset handoff.

Do not reconnect Decision Intelligence output to AI Chat without explicit user approval and a new active plan.

Previous full index was preserved at `project_docs/archive/superseded_active_2026_05_24/INDEX_pre_map_cleanup_2026_05_24.md`.
