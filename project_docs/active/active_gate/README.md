Goal: Await user direction for local Datastream publishing.

## User Outcome

The user decides when and how local Datastream publishing work resumes.

## Scope

Hold the next implementation assignment until the user gives direction in chat.

## Contracts

Use the [execution status](../status/project_execution_status.md), [authorization record](../status/phase_authorization.json) and [publishing contract](../contracts/publishing_portal_table_snapshot.md).

## Acceptance

The user confirms the next assignment in chat before Codex opens a work gate.

## Verification

Run `python .codex/hooks/ci_harness_check.py` and `git diff --check` when updating the work gate.

## Owner And Control Return

The user owns the next decision in chat.
