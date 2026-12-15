# Active Documentation Map

Give Codex and frontend agents a map, not a 1000 page instruction manual.

This file is the active navigation hub. If this file conflicts with an archived or completed document, this file wins.

## Find the relevant context

Use this map to find the area your task touches. For phase or handoff work, start with [execution status](status/project_execution_status.md) and follow its links to the authorization, gate, and relevant contract. For harness work, use the [harness map](agent_harness/README.md).

## Current Direction

Datastream Hub connects local test sign-in to Devstream, Slipstream, and Publishing Portal. Readers use a dedicated workspace with local notes and follow-ups alongside the two reader apps. The [Windows startup roadmap](datastream_windows_startup.md) describes the launcher.

AI Chat is a BI-first NLP workspace. Grounded answers, semantic-model reasoning, tables, charts, conversational refinements, artifact inspection, and BI exports are the active product scope.

Decision Intelligence workspaces, decision frames, readiness and capability panels, command-center output, decision assets, Evidence Board, Decision Map, Scenario Compare, and Decision Output exports are not part of AI Chat. Their backend services may remain isolated for compatibility only.

Dataset identity and semantic truth remain required for every BI answer and chart.

The user accepted the shared dark theme. AI Chat's model routing, layout and conversation management are engineering-complete. Live provider access and quality remain unverified, and AI Chat and ML Studio retain their separate acceptance boundaries. The [active gate](active_gate/README.md) controls execution. [Status](status/project_execution_status.md) records verification and ownership.

## Active Areas

| Area | Location | Rule |
| --- | --- | --- |
| Status | `project_docs/active/status/` | Keep short; archive long history |
| Current status | `project_docs/active/status/project_execution_status.md` | Single current source of truth |
| Phase authorization | `project_docs/active/status/phase_authorization.json` | Machine-readable authority and allowed path boundary |
| Documentation governance | `project_docs/active/rules/DOCUMENTATION_GOVERNANCE.md` | Authority, lifecycle, status, and handoff rules |
| Completed rollout history | `project_docs/archive/ai_chat_decision_output_unification_rollout_completed.md` | Historical reference only; do not use as the current plan |
| Completed AI Chat milestones | `project_docs/archive/ai_chat_completed_milestones/` | Historical reference only |
| Contracts | `project_docs/active/contracts/` | Backend/frontend payload truth |
| Dashboard canvas state contract | `project_docs/active/contracts/dashboard_canvas_state.md` | Local-first dashboard canvas, layout, and sharing skeleton state |
| Dataset governance contract | `project_docs/active/contracts/data_catalog_lineage.md` | Readiness policy and enforcement truth |
| Multiple-source workspace contract | `project_docs/active/contracts/multiple_data_source_workspace.md` | Source, workspace membership, and analysis-context truth |
| PostgreSQL workspace | `project_docs/active/contracts/postgres_workspace.md` | Database discovery, selected snapshots, and reopening saved models |
| Multiple-source relationship contract | `project_docs/active/contracts/multiple_data_source_relationships.md` | Relationship persistence, validation, diagnostics, and activation truth |
| Project active gate | `project_docs/active/active_gate/README.md` | Current coordinated phase |
| Publishing Portal | [Private reports contract](contracts/publishing_portal_reports.md) · [Private table snapshot contract](contracts/publishing_portal_table_snapshot.md) | Private report packages and snapshot compatibility |
| Saved datasets | `project_docs/active/saved_datasets/README.md` | Named persistence, governed activation, and integration order |
| Semantic Model Builder | `project_docs/active/semantic_models/README.md` | Dataset-scoped validation, named revisions, and delivery order |
| Analytics product rebuild | `project_docs/active/analytics/README.md` | Product requirements and verification scope |
| Business Objects | `project_docs/active/business_objects/README.md` | Configurable definitions, record browsing, and Analytics integration |
| ML Studio roadmap | `project_docs/active/ml_studio/README.md` | Durable whole-product requirements and acceptance boundaries; status owns delivery truth |
| Completed data and backend roadmap | `project_docs/archive/multiple_data_sources_implementation_plan_completed.md` | Historical delivery record; not active scope |
| Deferred planning | `project_docs/active/future/README.md` | The one home for all deferred active-folder plans; not active until promoted |
| Agent harness | `project_docs/active/agent_harness/` | Reusable agent backbone, hooks, and validation |
| Handoffs | `project_docs/active/ai_hand_off/` | Active handoffs only |
| Reviews | `project_docs/active/reviews/` | Focused review docs |
| Archive | `project_docs/archive/` | Historical context only |

## Coordination

[Documentation governance](rules/DOCUMENTATION_GOVERNANCE.md) defines phase records and when to update them. Follow [frontend ownership and review](rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) for handoffs. The user owns browser acceptance and discusses it in chat. Request explicit authorization before using browser tools for this project.

## Current Active File

`project_docs/active/status/project_execution_status.md`

## Superseded Or Completed Records

| Record | Current Location |
| --- | --- |
| Full old active status | `project_docs/archive/superseded_active_2026_05_24/decision_intelligence_execution_status_full_2026_05_24.md` |
| Old Phase 4 dataset plan | `project_docs/archive/superseded_active_2026_05_24/next_focus_execution_plan_old_phase4_dataset_2026_05_24.md` |
| Old Phase 4 Gemini dataset handoff | `project_docs/archive/superseded_active_2026_05_24/phase_4_gemini_frontend_canonical_active_dataset.md` |

Previous full active README was preserved at `project_docs/archive/superseded_active_2026_05_24/active_README_pre_map_cleanup_2026_05_24.md`.
