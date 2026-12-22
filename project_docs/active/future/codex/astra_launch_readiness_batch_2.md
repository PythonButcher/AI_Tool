# Astra 6.3 assignment — Datastream launch readiness, batch 2

Implement and verify tasks 6–10 **when the user starts this assignment**. Build on [batch 1](astra_launch_readiness_batch_1.md) and its [staging and recovery runbook](../../../../launch_readiness/README.md). The main new feature is a working **Admin Portal** inside Datastream. An administrator signs in through the existing Hub, opens every app available to a developer, and has one additional place to manage accounts, permissions, logs, monitoring and security. Keep AI Chat tests offline.

## Boundaries and baseline

- Read [AGENTS.md](../../../../AGENTS.md), the [active gate](../../active_gate/README.md), [phase authorization](../../status/phase_authorization.json) and [Gemini’s assignment](../../postgres_multi_table_power_query.md). Keep the phase’s top-level `allowed_paths` read-only, including shared catalog and PostgreSQL code, contracts and tests. Preserve the gate, status, authorization and every `GEMINI.md`.
- Record the starting revision and worktree status. Preserve existing work, use `apply_patch` and keep each task independently reviewable. Use a disposable checkout for builds. Use synthetic data, temporary credentials and private loopback services. Clean up only what you start. No production accounts, live providers, cloud deployments, repository settings changes or changes to companion repositories.
- Preserve `Launch-Datastream.cmd`, local URLs, existing credentials, saved data paths, default permissions and companion startup. Deliver the Admin Portal in both the normal local Hub and opt-in staging. Retain one tenant per Devstream process and storage directory. Use the existing account system. External identity providers and SSO are outside this batch.
- With explicit authorization in the kickoff message, limit browser-visible changes to the Hub account and navigation integration, the new Admin Portal and their tests. Keep the [frontend ownership rules](../../rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md) in effect. Use API, HTTP, component and build checks. Leave browser tools, final browser acceptance and task 11 to the user unless separately authorized.
- Before and after changes, run `python -m pytest -q tests/test_datastream_local.py tests/test_devstream_portal_integration.py tests/launch_checks`. Put new repeatable tests in [tests/launch_checks](../../../../tests/launch_checks/). Keep expensive load drills and PostgreSQL setup separate from the default release command.
- Continue independent tasks if one is blocked. For a reserved-file conflict, give the exact path, failing request, expected and actual behavior, and the smallest change the owner would need to make. Treat a new desktop regression as a blocker for the affected change.

## 6. Add the admin account and protect the Admin Portal

**Deliverable.** Add a third test account named `admin` alongside `dev` and `user`. Give it a distinct identity and generated password. Add an **Admin Portal** app card to the Datastream Hub and a protected destination with a return path to the Hub. Task 9 supplies the working screens and services.

| Account | Default application access | Admin Portal |
| --- | --- | --- |
| `admin` | Every app, tool and publishing operation available to `dev`, under its own identity | Visible and accessible |
| `dev` | Existing developer and publisher access | Hidden and denied |
| `user` | Existing reader apps and granted reports | Hidden and denied |
| Signed out | Existing public landing and sign-in | Hidden and denied |

- Provision all three accounts on fresh setup. Support existing two-account profiles with a safe, repeatable upgrade that adds only the missing admin. Preserve passwords, account IDs, grants, saved work and unrelated settings. Never silently recreate a disabled or removed admin. Document the private credential retrieval and recovery steps. Test on disposable copies only.
- Resolve administrative permission separately from publishing permission on the server. Update existing developer-only checks wherever needed for parity, including staging, dataset selection and report publishing. Preserve tenant isolation, ownership and private report grants. Admins cannot read ungranted reports or withdraw someone else's publication by virtue of their role.
- Check current account status, tenant and permission on every admin API read and write. Protect cookie writes against CSRF. Respect the local session cookie path and existing Hub proxy. Do not trust a browser-supplied role or treat a hidden card as access control. Clear admin data on logout, expiry, permission loss and account changes.

**Verify.** Test fresh setup, two-account upgrade, a repeated upgrade and restart. Compare the three accounts' Hub cards and actions. Show both `admin` and `dev` opening Devstream, saving work and publishing under their own identities. Test direct Admin Portal URLs and API requests with each role. Expect 401 for anonymous API access and 403 for authenticated non-admins. Test a foreign tenant, a stale session and a switch from `admin` to `dev` in the same Hub session. No admin content may remain visible.

Start with [Hub accounts](../../../../backend/datastream_accounts.py), [desktop provisioning](../../../../backend/datastream_desktop.py), [session handling](../../../../publishing_portal/backend/test_accounts.py), [publishing identity](../../../../backend/publishing_portal.py), [staging](../../../../launch_readiness/staging.py), [Hub navigation](../../../../frontend/frontend/src/components/layout/PlatformShell.jsx) and [Hub app cards](../../../../frontend/frontend/src/components/layout/PlatformHub.jsx).

## 7. Let a publisher withdraw a private report

**Deliverable.** Add an authenticated API operation and a copy-ready example for an owner to withdraw their current release. Document the request, response, retry behavior and handling of older versions in the [report contract](../../contracts/publishing_portal_reports.md). Keep the withdrawal durable and preserve release history. A stale request must never withdraw a newer release.

**Verify.** Publish two versions with distinct attachments. Confirm a granted reader can open the current and pinned links before withdrawal. After withdrawal, verify the report disappears from the library and current, pinned and attachment URLs deny access, including the older pin while the publication is withdrawn. Check any applicable [snapshot routes](../../contracts/publishing_portal_table_snapshot.md) too. Repeat the request, restart the service and confirm access stays denied. Test anonymous callers, readers, another publisher in the same tenant and a foreign tenant. Confirm an unrelated report remains readable.

Start with the [Portal store](../../../../publishing_portal/backend/snapshots.py), [report tests](../../../../tests/test_publishing_portal_reports.py) and [batch 1 access checks](../../../../tests/launch_checks/test_access.py). Use independent identity fixtures if task 6 is blocked.

## 8. Set and test workload limits

**Deliverable.** Create a repeatable, bounded workload drill for spreadsheet uploads, PostgreSQL snapshot imports and concurrent API requests. Inventory existing limits first. Document the tested machine, fixture sizes, concurrency, elapsed time, peak process memory and first observed failure or highest tested load. Add actionable errors and enforce missing limits in owned code where measurements justify them.

**Verify.** Exercise a valid request near a limit, an oversized request, a controlled timeout and a small concurrent mix of valid and rejected requests. Check that rejection leaves no partial dataset or snapshot, previously saved work still opens and the next valid request succeeds. Stop at a documented resource ceiling. Use an explicitly disposable PostgreSQL cluster through the existing test fixture, keeping live database routes disabled in staging. Report any untested PostgreSQL cases separately.

Start with [upload handling](../../../../backend/routes/upload.py), the [PostgreSQL limits](../../contracts/postgres_workspace.md) and [disposable fixture](../../../../tests/test_postgres_workspace.py). Keep multi-table Power Query out of this drill.

## 9. Build the Admin Portal and expand logging and monitoring

**Deliverable.** Build a usable first version inside the Hub with five sections. Connect each section to real, tenant-scoped backend data. Use the existing Datastream visual style. Provide loading, empty, unavailable and error states. Keep implementation of the backend and diagnostics moving even if the UI is blocked.

| Section | What an administrator can do in this batch |
| --- | --- |
| Accounts | List accounts, view status and last sign-in when available, disable an account and re-enable it. Prevent locking out the last active administrator. |
| Permissions | Inspect effective app and publishing rights by account. Suspend and restore a developer's publishing permission independently of administration and Devstream access. Keep admin privileges unavailable to `dev` and `user`. |
| Activity logs | Search and filter recent events by time, account, service, action, result and request ID. Open a redacted event detail and follow related events across services. |
| Monitoring | Show current Hub, Devstream API and Publishing Portal health, last check time, recent request failures and response times. Allow refresh. Distinguish unavailable, unconfigured and stale services from healthy ones. |
| Security | Review failed sign-ins, denied access, account changes and permission changes. Show who changed what and when. Document where future controls such as MFA, session revocation and sign-in alerts would fit. Leave unimplemented controls out of the live UI. |

**Enforcement and logging.** Persist account and permission changes, recheck them on the next protected request and record the acting administrator, target, time, outcome and non-sensitive change. Re-enabling an account must require a fresh login. Cover every publishing path, including direct API calls. Document any legacy desktop endpoints whose access cannot be enforced without a separate change. Never present an unenforced setting as effective.

Extend the existing readiness checks. Return a request ID on API responses and propagate it through Devstream-to-Portal calls. Record structured events for sign-in, access denials, admin actions, failed imports, report releases and withdrawals, publishing failures and unavailable dependencies. Include service, operation, timestamp, outcome, safe error code and duration where applicable. Bound log retention and page sizes. Keep sensitive diagnostics behind admin authorization. Document storage, retention, backup and restore behavior for new state.

**Verify.** Disable a signed-in test account, confirm the next protected request fails, re-enable it and verify a fresh login. Suspend publishing for `dev`, prove ordinary Devstream access still works and publishing fails, then restore it. Verify persistence across restart, audit history and last-admin protection. Prove `dev`, `user` and a foreign tenant cannot read or mutate admin data through direct requests.

Trigger a rejected import, a publishing failure and an unavailable dependency. Find one failed request across services by ID in the Admin Portal. Show health changing on failure and recovery. Put unique synthetic markers in credentials, uploaded rows, report contents and chat prompts. Assert they are absent from logs, admin responses and public errors. Return a redacted trace and a short manual walkthrough for the user.

Start with [staging readiness](../../../../launch_readiness/staging.py), [Devstream publishing](../../../../backend/devstream_reports.py) and the [HTTP drill](../../../../tests/launch_checks/smoke.py).

## 10. Test AI Chat before enabling it for real data

**Deliverable.** Document what the BI Chat route sends to a model provider, including user text, conversation history and calculated results. Capture requests with a mock client. Verify the [routing contract](../../contracts/ai_chat_model_routing.md) for input bounds, call count, retries, timeout and output token limits. Keep provider calls disabled in staging. Do not enable live AI access or reconnect retired Decision Intelligence features.

**Verify.** Send known-answer questions through `POST /api/decision/chat/turns` for a total, grouped comparison and filtered result. Change the selected dataset and prove the answers change accordingly. Check that local answers and governance refusals make no provider call. Simulate success, a timeout, missing credentials and an unavailable provider. Preserve the computed answer and its source when commentary fails or contradicts it. Confirm raw dataset rows, private source handles and credentials are absent from model messages. Report measured call counts and enforced limits separately from any untested live cost or quality claims.

Start with the [chat route](../../../../backend/routes/decision_chat.py), [model router](../../../../backend/services/chat_model_router.py) and [existing offline tests](../../../../tests/test_chat_model_router.py).

## Final verification and return

1. Run the baseline again, focused Hub and Admin Portal component tests, the API checks for each task and `python -m launch_readiness.release` from a clean disposable checkout containing the proposed changes. Verify the three accounts in local mode with staging settings absent and separately in staging. Run `git diff --check` and compare all changed and new files against the starting worktree and reserved paths.
2. For each task return **Complete**, **Partial** or **Blocked**, changed files, exact commands, results and remaining decisions. Include how to obtain the admin credential privately, where to open the portal, an account access matrix, permission and withdrawal checks, workload measurements, a redacted failure trace and AI answer comparisons. Identify skipped checks and future security work explicitly. Never include passwords or tokens in the report.
3. Stop after the report and wait for user review. Do not begin browser work, another batch or a deployment.
