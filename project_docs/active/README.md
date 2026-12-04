# Active Documentation Map

Give Codex and frontend agents a map, not a 1000 page instruction manual.

This file is the active navigation hub. If this file conflicts with an archived or completed document, this file wins.

## Read First

| Step | Read | Why |
| --- | --- | --- |
| 1 | `project_docs/active/status/project_execution_status.md` | Short current truth |
| 2 | `project_docs/active/status/phase_authorization.json` | Canonical implementation authority |
| 3 | `project_docs/active/rules/DOCUMENTATION_GOVERNANCE.md` | Authority and lifecycle boundaries |
| 4 | `project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md` | Ownership boundary |
| 5 | `project_docs/active/active_gate/README.md` | Current gate and owner |
| 6 | `project_docs/active/codex_harness_engineering.md` | Run efficiency for substantial Codex work |
| 7 | `project_docs/active/agent_harness/README.md` | Reusable harness, hooks, and future-project template |

## Current Direction

Datastream Hub connects local test sign-in to Devstream, Slipstream, and Publishing Portal. Readers use a dedicated workspace with local notes and follow-ups alongside the two reader apps. The [Windows setup guide](../../README.md#run-the-local-datastream-platform-on-windows) explains how to run the platform.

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
| Project active gate | `project_docs/active/active_gate/README.md` | The only active work workspace |
| Publishing Portal | [Private table snapshot contract](contracts/publishing_portal_table_snapshot.md) · [Build plan](future/codex/datastream_publishing_portal_standalone_application_build_plan.md) | Local pilot and longer-term reporting scope |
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

## Response Clarity Rule

Rollout plans must be written in plain language. Use short phase names, one purpose at a time, and direct acceptance checks. If a plan mentions a technical concept such as CDD, Decision Map, Dataset Trust, gates, or dashboard state, define it immediately.

## Prompt Goal Format

Every prompt written for Antigravity, Codex in a future session, or another agent must start with `Goal:` and state the standalone outcome. It must then name target files, active docs, exact source or contract fields, acceptance checks, verification commands where relevant, and ownership constraints. Antigravity prompts follow this same format because Antigravity supports goals. Prompts stay forward-looking, directly executable, and free of code blocks.

By default, `Goal:` prompts belong in handoff files under `project_docs/active/ai_hand_off/`, not in the chat final response. The final response should link or name the handoff file so the receiving agent can read it through the auto-handoff flow. Paste the full prompt in chat only when the user explicitly asks for that output.

Codex-owned current goals and gate truth belong only in `project_docs/active/active_gate/README.md`. That README is the sole file permitted under `active_gate/` and must be detailed enough to execute without a companion goal or kickoff file. Active Antigravity UI assignments belong in `project_docs/active/ai_hand_off/`; Antigravity does not create backend work for Codex or own the active gate.

## Active-Gate Rule

The project has one true active workspace: `project_docs/active/active_gate/README.md`. It is the only authoritative gate document; do not create separate goal, kickoff, plan, status, or supporting files inside `active_gate/`. Agents must not infer the next phase from product-area folders, `completed/`, `future/`, archive files, or the mere existence of an old handoff. The project status routes to the active-gate README, and the ranking source must be named there when the gate comes from a council recommendation.

## Repair Handoff Clarity

When Codex finds a frontend-agent implementation is not complete, the active handoff must make the repair obvious. Put `REPAIR REQUIRED` near the top, name the exact source-level blocker in a short `Repair Blocker` section, and state the exact target files and acceptance checks. Do not bury the issue inside general goal text. The receiving agent should be able to open the handoff and immediately see what is wrong, where to fix it, and how to prove the repair.

## Orchestration Rule

For the overall project, Codex must facilitate, not only complete isolated work items. Every wrap-up for backend work must say the current gate in plain language: complete end to end, blocked, or ready for frontend.

Codex facilitates the project, owns the active markdown truth, implements or verifies backend work, and decides when a frontend gap is ready for Antigravity. Antigravity implements only the current bounded UI handoff, then returns source and verification evidence for Codex review. Do not leave the user to decide which agent acts next.

Do not create an Antigravity handoff until Codex has confirmed a concrete frontend gap or the user explicitly asks for frontend work. Backend-only completion should be recorded as backend-only completion, not phase completion.

When Codex determines Antigravity needs UI work, Codex must create or update a handoff file containing the clean `Goal:` prompt. The user should not have to copy a prompt from chat into another agent. Each handoff must distinguish non-negotiable contract and acceptance requirements from the presentation choices Antigravity may make creatively.

Antigravity frontend reviews must stay lightweight unless the user asks for deeper verification. Codex should use the active handoff, targeted source review, focused diff, and contract evidence before running expensive tools. A source-level blocker is enough to call `Not complete`; do not keep spending tokens on builds, browser automation, or broad scans after the blocker is clear.

Frontend builds are for inconclusive source review, missing or questionable Antigravity build evidence, likely syntax/import failures, or explicit user requests. Browser/E2E checks are not the default review path; use them only when the gate depends on visible behavior and cheaper evidence is clean or insufficient.

Before starting, handing off, or closing a numbered roadmap phase, run `python .codex/hooks/agent_harness_check.py`. Status declares one roadmap phase in its own field, while the current gate uses a plain descriptive name. Never combine `Phase N / Slice N`. The documentation-governance check rejects a complete brief still kept in the current path, completed reference files under `current/`, ambiguous combined numbering, and active work without a declared roadmap phase. The explicit idle state `Awaiting User Epic Goal` is allowed so the user can author the next gate without inherited agent scope. Use the `project-doc-governance` skill to repair any reported issue before continuing.

## Browser Acceptance Control

The user exclusively controls browser-level acceptance. Codex must not launch, navigate, automate, upload through, export from, or claim browser verification unless the user explicitly requests that specific browser action. Any browser checklist or acceptance discussion stays in chat. Never create, update, retain, or link a project goal, handoff, checklist, prompt, or other file for user browser acceptance.

## Status File Discipline

The active status file is for current truth, the current gate, and the latest verified fact. It is not an implementation diary. When a phase is fully closed and verified, move detailed work notes to `project_docs/archive/` and leave a short archive pointer in active status.

## Phase Wrap-Up Rule

When Codex wraps up a project phase or clears a phase gate, Codex must replace `project_docs/active/active_gate/README.md` with the next clean, standalone `Goal:` when Codex remains the owner, or create a handoff file when another agent owns the next work. The new active-gate README must not recap prior phases, review history, implementation history, or who approved earlier work. It may include only the minimum prerequisite state needed to start safely, then define the current target, contract, acceptance, boundaries, verification, owner, and control return.

Before sending a final response after substantial project work, Codex must run this stop check: did this response clear a backend gate, clear a frontend gate, wrap a project phase, mark a goal complete, or identify Antigravity as the next owner? If yes and a forward-looking prompt is required, store it in a handoff file and reference that file in the final response. A status summary without the required handoff file reference is incomplete.

## Current Active File

`project_docs/active/status/project_execution_status.md`

## Superseded Or Completed Records

| Record | Current Location |
| --- | --- |
| Full old active status | `project_docs/archive/superseded_active_2026_05_24/decision_intelligence_execution_status_full_2026_05_24.md` |
| Old Phase 4 dataset plan | `project_docs/archive/superseded_active_2026_05_24/next_focus_execution_plan_old_phase4_dataset_2026_05_24.md` |
| Old Phase 4 Gemini dataset handoff | `project_docs/archive/superseded_active_2026_05_24/phase_4_gemini_frontend_canonical_active_dataset.md` |

Previous full active README was preserved at `project_docs/archive/superseded_active_2026_05_24/active_README_pre_map_cleanup_2026_05_24.md`.
