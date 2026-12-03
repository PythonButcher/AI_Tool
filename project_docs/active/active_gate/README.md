Goal: Let Datastream users sign in at the Hub, publish selected Devstream and Slipstream data, and read permitted reports in the Publishing Portal.

## User Outcome

The two local test accounts work across the connected apps, and the Hub opens the Publishing Portal in the same tab.

## Scope

**Current Step**: Step 1: Connect shared sign-in and Portal launch

**Target Files**: The Hub shell and account UI, local publishing proxy, Portal shell and Windows startup instructions.

**Step Acceptance**: The Hub can sign in as either test account. Connected apps use the same session and identity when opened through the Hub.

**Step Verification**: Check session and navigation tests, then exercise the real local services in two Chrome contexts.

**Next Step**: Wire selected source content to the approval and release flow, then add the private Library view.

**Continuation Rule**: Codex continues through the bounded steps and integrates agent work under this gate.

**Stop Condition**: Return control in chat after verifying the integrated flow or identifying a concrete dependency blocker.

- [ ] **Step 1: Connect shared sign-in and Portal launch** — [IN PROGRESS]
- [ ] **Step 2: Publish selected Devstream and Slipstream data** — [PENDING]
- [ ] **Step 3: Read permitted releases from the Portal Library** — [PENDING]

## Contracts

Use the [publishing contract](../contracts/publishing_portal_table_snapshot.md) and [Portal roadmap](../future/codex/datastream_publishing_portal_standalone_application_build_plan.md#2-connect-devstream-publishing-and-release-the-private-reader-experience).

## Acceptance

Sign in through the Hub, open connected apps and verify the same server role. Use the developer profile to approve and release chosen data and the reader profile to discover and open permitted reports. Verify denial, session isolation and sign-out. Keep future real sign-in on its existing provider boundary.

## Verification

Run the focused publishing backend and frontend tests, frontend builds, real-service Chrome flow, `python .codex/hooks/ci_harness_check.py` and `git diff --check`.

## Owner And Control Return

Codex owns engineering delivery. The user owns the browser decision in chat.
