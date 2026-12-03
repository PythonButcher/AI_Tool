Goal: Await user direction for local Datastream account and publishing work.

## User Outcome

The user decides when local Datastream work resumes and what it covers.

## Scope

Hold implementation until the user gives further direction in chat.

## Contracts

Use the [execution status](../status/project_execution_status.md), [authorization record](../status/phase_authorization.json) and [publishing contract](../contracts/publishing_portal_table_snapshot.md).

## Acceptance

The user provides direction in chat before Codex opens another work gate.

## Verification

Run `python .codex/hooks/ci_harness_check.py` and `git diff --check` when updating the work gate.

## Owner And Control Return

The user owns the next decision in chat.
