# Documentation Governance

## Authority Order

Repository-wide behavior starts in `AGENTS.md`. `project_docs/INDEX.md` and `project_docs/active/README.md` route readers. This document defines documentation boundaries. Execution status reports current truth. `project_docs/active/status/phase_authorization.json` records implementation authority. The sole active gate is the executable plan. Durable roadmaps and contracts support that gate. Handoffs authorize only bounded specialist work. Future and archive files never authorize current work.

Resolve contradictions that affect the current work before relying on the disputed record. Continue independent work where the evidence and authorization are clear.

## Lifecycle And Authorization

The allowed lifecycle values are `NOT STARTED`, `IN PROGRESS`, `AWAITING USER ACCEPTANCE`, `BLOCKED`, and `COMPLETE`. The allowed authorization values are `REVIEW_ONLY` and `AUTHORIZED`.

A direct user instruction to begin, start, resume, or implement a named phase is implementation authorization for that phase. Record the instruction and align status and gate identity before implementation. Review-only phase work can inspect source and edit the review paths in the authorization record. Directly requested harness maintenance is independent of the phase record.

Authorization is never inferred from a roadmap, proposed plan, handoff, source diff, or previous status. The authorization record must explicitly state whether Codex frontend edits are allowed.

## Current Work Boundary

`project_docs/active/active_gate/README.md` is the sole current-work plan and the only file permitted in that directory. Its Scope section names `Current Step`, `Target Files`, `Step Acceptance`, `Step Verification`, `Next Step`, `Continuation Rule`, and `Stop Condition`, followed by one ordered checklist for the complete phase.

Checklist numbering is consecutive. Exactly one item is `[IN PROGRESS]`. Earlier items are checked and `[COMPLETED]`. Later items are unchecked and `[PENDING]`. `Current Step` and execution-status `Current Milestone` match the in-progress item. Use a step for an outcome worth tracking across sessions. Routine implementation and verification can happen within that step.

When Codex owns an authorized phase in progress, it must continue through executable bounded steps without waiting for the user to ask what comes next. Stop only for a concrete blocker, a recorded ownership handoff, a user-requested pause, or the phase acceptance boundary.

## Status Boundary

Execution status contains one roadmap phase and the required lifecycle, state meaning, milestone, automatic continuation, ownership, readiness, required action, and completion rule. It does not preview a later phase; the roadmap owns future sequence.

Codex-owned work in progress uses `CONTINUE`. Antigravity-owned work uses `WAIT_FOR_AGENT`. User action, including starting a designated Gemini desktop handoff, uses `WAIT_FOR_USER`. Blocked and complete states use `BLOCKED` and `COMPLETE` respectively.

## Handoff Boundary

Gemini or Antigravity may own work when Frontend Readiness is `backend_contract_ready` or `frontend_repair_only` and exactly one non-README Markdown handoff exists. A repair requires a visible `REPAIR REQUIRED` label and an evidence-backed blocker. Retain a handoff with Codex or user ownership only if status records it as returned for Codex review.

Codex owns backend work, contracts, architecture, documentation, orchestration, readiness, and review. Antigravity owns only the bounded React work named by an active handoff. The user owns product direction and final browser acceptance.

## Storage Boundary

Current truth belongs under `project_docs/active/`. Deferred proposals belong under `project_docs/active/future/`. Completed or superseded material belongs under `project_docs/archive/`. Never modify any `GEMINI.md` file.

## Verification

Run `python .codex/hooks/agent_harness_check.py` for structural changes and add `--phase-diff` when validating the phase's implementation scope or closing a phase. The default check includes the active-gate validator. For changes to hook code, run `python .codex/hooks/ci_harness_check.py`, which includes the structural validator, hook tests, and whitespace check.
