# Datastream Admin Portal — operator guide and security implementation plan

**Use today** · [Sign in and manage access](#operate-the-current-portal) · [Respond to an incident](#respond-to-an-incident) · [Integrate with the current API](#current-admin-api)

**Proposed work** · [Secure every app](#secure-every-app) · [Build in stages](#build-in-stages) · [Verify enforcement](#verify-enforcement)

> **Scope of a disable today.** Disabling an account invalidates its Hub session for protected requests. Some local Devstream APIs still accept direct requests without a Hub session. Slipstream and Context Ledger have separate access boundaries. Treat the installation as private to a trusted operator. Keep it off shared networks and use synthetic data for drills.

The first part describes the Batch 2 implementation. The second part is a proposal for shared use. It does not activate a project phase or change any permission.

## Operate the current portal

1. Start [the normal Windows launcher](../../datastream_windows_startup.md) with `Launch-Datastream.cmd`. Open the [local Hub](http://localhost:3000/), sign in as `admin`, then select **Admin Portal**. You can bookmark the [admin page](http://localhost:3000/?app=admin). Opt-in [staging](../../../../launch_readiness/README.md) uses a separate [Hub](http://localhost:13000/) and credentials.
2. Retrieve the generated password privately as the Windows profile owner. In `%LOCALAPPDATA%\Datastream\PublishingPortal`, a fresh desktop profile uses `test-account-passwords.txt`. An upgraded two-account profile uses `test-accounts.admin.txt` for the new password. For staging, a missing file or lost access, follow [private credentials and recovery](../../../../launch_readiness/admin.md#private-credentials-and-recovery). Never share these files or paste their contents into tickets.
3. Check the environment, account and target before changing access. Use separate browser profiles for the administrator and test users. Keep the hostname consistent. When finished, return through **Datastream Hub** and sign out. Close companion sessions separately.

| Enabled local account | Reader apps | Devstream and developer tools | Publish | Admin Portal |
| --- | --- | --- | --- | --- |
| `user` | Yes | No | No | No |
| `dev` | Yes | Yes | Yes, unless suspended | No |
| `admin` | Yes | Yes | Yes, as itself | Yes |
| Signed out | No | No | No | No |

This table describes Hub access. Reader apps include Publishing Portal, Slipstream and Context Ledger when configured. A launch link says nothing about a companion's session. Each private report requires a View grant, even for the publisher or administrator. The [current report workflow](../../contracts/publishing_portal_reports.md) supports `user` as its recipient. The portal cannot create users, promote accounts or edit report grants.

### Choose the smallest change

| Goal | Steps in the portal | Confirm the outcome |
| --- | --- | --- |
| Stop sign-in | In **Accounts**, check status and last successful sign-in. Select **Disable** for `dev` or `user`, review the target and choose **Confirm**. | Refresh. The old session's next protected request must fail. **Re-enable** requires a fresh sign-in. The last administrator is protected. |
| Pause releases while work continues | In **Permissions**, select **Suspend publishing** for the enabled `dev` account and confirm. | Reopen saved work as `dev`. A new publish request must fail, including through the direct API. Existing releases stay visible to granted readers. **Restore publishing** and refresh after approval. |
| Review an access change | In **Security**, set **Since** and **Account**, then **Apply**. Expand the event. | Match the administrator, target, setting, time and outcome. This view also includes failed sign-ins, denials and missing or inaccessible releases. Investigate before attributing intent. |
| Trace a failure | In **Activity logs**, filter by service, result, exact action or **Request ID**. Expand the event and choose **Related events**. | Match the Devstream and Publishing Portal events when both services handled the request. Record the safe error code and ID. Use **Reset** or **Older events** to widen the search. |
| Check an outage | In **Monitoring**, select **Refresh**. Compare the last check, probe time and recent failures for Hub, Devstream API and Publishing Portal. | A check older than 60 seconds is stale. Distinguish unavailable from unconfigured. The sample covers up to 100 events per service, including denials. It cannot establish uptime or companion health. |

If confirmation fails or times out, refresh the account and inspect **Security** before retrying. A sign-in timestamp is historical. It cannot tell you whether a session is active.

## Respond to an incident

- **Wrong report shared.** If the publisher is trusted, have the owner [withdraw the release](../../contracts/publishing_portal_reports.md#withdraw-a-release) using the receipt's expected current version **before** suspending publishing. A 409 requires reviewing the newer version. Retry an uncertain request with the original version. Verify current and pinned links, snapshots and attachments return 404. Withdrawal preserves history. Check separately for downloaded copies.
- **Suspected compromise or departure.** Disable the affected account immediately. If the administrator is compromised, isolate the host and use offline recovery. Restrict access to the Windows profile and stop affected services when necessary. Review companion identities, connector credentials, running jobs, local notes, exports and shared reports separately. If a disabled owner cannot withdraw, keep the affected service isolated pending trusted recovery. There is no administrator ownership override.
- **Repeated failures or unexpected changes.** Correlate sign-ins, changes and service errors by time, actor and request ID. Preserve restricted evidence before older events roll off. Record the affected systems, containment steps and unresolved access. Verify denial from an existing session and normal operation for an unaffected account before closing the incident.
- **Recovery.** Stop all writers. Back up the private profile and related data together, restrict access to copies and store credentials separately. Follow the [offline restore procedure](../../../../launch_readiness/README.md#offline-backup-and-recovery) in isolation. Old settings can restore old permissions and session versions. Reconcile disabled accounts, grants, withdrawals and credential changes before reconnecting. Never delete settings to force an administrator to reappear.

## Current admin API

Use the authenticated Hub origin and the prefix `/api/publishing/v1/admin`. The [server](../../../../backend/datastream_admin.py) checks the current tenant and administrator on each request. Anonymous requests receive 401 and authenticated non-admins receive 403. For cookie-authenticated writes, send the session response's `csrf_token` as `X-Datastream-CSRF`. Keep it out of URLs and logs.

| Method and relative path | Contract |
| --- | --- |
| `GET /accounts` | Tenant, actor, status, last sign-in and effective `can_admin`, `can_open_devstream` and `can_publish` flags. |
| `POST /accounts/{actor}` | One boolean per request. Send `{"enabled":false}` for `dev` or `user`, or `{"can_publish":false}` for `dev`. Use `true` to reverse. Last-admin disable returns 409. Read back the result. |
| `GET /events` | Filter with `q`, `since` (ISO time), `account` (actor or target), `service`, `action`, `result`, `request_id` or `security=1`. Pass returned `before` for older entries. |
| `GET /monitoring` | Hub `/ready`, Devstream `/api/ready` and Publishing `/api/publishing/v1/ready`. Capture the response's `X-Request-ID` for troubleshooting. |

The private audit database retains the newest 5,000 events per file, 40 per page. Last successful sign-ins are stored separately. Settings replacement and audit commit use separate files, so a crash can leave a missing event. Routine logging can also fail. There is no automated alerting, multifactor authentication (MFA) or per-session revocation today.

## Secure every app

**Proposed for shared deployments.** Start with the [Hub application list](../../../../frontend/frontend/src/components/layout/platformHubData.js). Assign each service owner responsibility for enforcing access at the API and storage boundary. Keep one tenant per Devstream process and storage root. Preserve the existing private launcher, accounts, saved work and opt-in staging restrictions. Staging excludes companion servers and live database, model-provider and workflow operations.

### What each service must enforce

| Surface and current boundary | Permissions to separate and enforce | Proof required before enabling the control |
| --- | --- | --- |
| Hub and reader workspace · local session, browser state | Open app, read or change personal notes, tasks and preferences. Scope storage by tenant and actor. Clear sensitive state on sign-out, expiry and account switch. | Switch accounts with a tab open, use Back and restore a saved link. No prior user's data, search suggestions or pending responses appear. |
| Admin Portal · protected tenant routes | Separate account management, access approval, audit review, monitoring and recovery. A read-only auditor cannot change policy. Administration grants no business content. | Direct API calls by a reader, auditor attempting writes or foreign administrator fail. Concurrent changes cannot remove the last administrator. |
| Devstream · legacy desktop data routes | Separate workspace discovery, upload, save, reopen, transform, Data Tools and Power Query execution, Data Model edits, Analytics and dashboard reads, export and publish. Enforce dataset, revision, row and column restrictions before computing results. | A revoked user cannot retrieve a saved preview, chart, aggregate, cached result, file or another workspace by ID. An authorized workspace still opens. |
| Database and file connectors · source access | Separate configuring a connection, using it, browsing metadata, importing, refreshing and rotating credentials. Keep secrets server-side. Restrict destinations, use read-only source accounts and bound request size, duration and concurrency. | A user allowed to refresh one dataset cannot list another schema, reveal credentials or redirect a connection. Rejected uploads leave no partial dataset. |
| AI Chat, ML Studio and workflows · derived data and jobs | Separate local analysis, external provider use, training, scheduling, execution, artifact retrieval and export. Recheck input scope before sending data or starting work. Treat prompts and document text as untrusted input. | A revoked job cannot deliver results. A blocked or local question makes zero provider calls. Use [offline provider fixtures](../../contracts/ai_chat_model_routing.md#offline-verification-and-data-boundary). |
| Publishing Portal · private reports and snapshots | Preserve owner-only updates and withdrawal. Check publisher rights on every producer path. Check current and selected-version View grants for pins and attachments. Review recipients, bytes and source revision before release. | Test direct, Devstream and Slipstream submissions. Verify a stale withdrawal preserves the newer release and a successful withdrawal closes every read path after restart. |
| Slipstream · companion launch and document evidence | Map the signed-in subject. Separate document upload, extraction, review, passage or page access, original download, CSV export and publication. Recheck evidence links in Slipstream. | A report reader without document access receives no page image, snippet, filename or original. Verify denial directly in the companion and through the Hub. |
| Context Ledger · separate demo identity | Replace fixture identity for shared use. Separate definition lookup, Blueprint editing, approval, receipt inspection and evidence access. Resolve exact revisions and scope by workspace. | A definition reader cannot approve a change or infer restricted supporting evidence. A missing identity mapping or unavailable revision fails safely. |

**Example.** A finance reader opens an approved sales snapshot. Publishing checks the report grant. Opening an invoice requires a separate Slipstream document grant. Looking up a measure requires Context Ledger access. Running a new query requires Devstream source access. If the source grant expires, block new queries and refreshes. Review independently released snapshots under their own distribution policy and withdraw affected releases when required. A downloaded workbook remains outside server control.

### Access lifecycle and trust

1. **Identify the person.** For shared use, integrate organizational sign-in with a stable issuer and subject mapped to one tenant. Keep local test accounts out of shared deployments. Require phishing-resistant MFA for administrators, recent authentication for high-impact changes, throttled sign-in attempts and verified recovery. Use [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) to design authentication and recovery.
2. **Grant the minimum scope.** Record subject or group, tenant, app, workspace, resource, actions, restrictions, approver, reason and expiry. Show effective access and its source, including inherited grants. Require independent approval for privilege elevation. Forbid self-approval. Review expiring and unused access with the resource owner. Remove group memberships, sessions, service credentials and scheduled work during offboarding.
3. **Authorize every operation.** Resolve identity from a verified session or scoped service credential. Look up the object within the tenant and workspace. Check active account, current policy, action, ownership, grant, expiry and data restrictions. Deny unknown actions, missing context and unavailable policy decisions. Apply the same rules to lists, counts, search, previews, downloads and background work. Follow [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).
4. **Protect sessions across apps.** For shared use, require HTTPS, host-only Secure and HttpOnly cookies, appropriate SameSite settings, session rotation and server-side revocation. Validate origin and anti-CSRF tokens for cookie writes. [Cookies do not isolate ports](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.5). Keep separate trust domains for companions. Never put credentials in launch URLs or widen the local cookie path to bridge apps. See [session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
5. **Propagate revocations.** Authenticate service calls with short-lived, audience-restricted credentials bound to the acting user and permitted action. Reject client-supplied identity headers. Recheck access on the next protected request, before executing queued work and before committing or serving results. Invalidate caches by tenant, subject, resource revision and policy version. Cancel affected work where possible. Report pending or failed revocations until each service confirms them.

### Extend the five screens

- **Accounts and Permissions** — Add a per-app access view showing the service owner, enforcement status, effective scope, source, expiry and last verification. Preview affected users, jobs and published copies. Require a reason and confirmation. Submit the expected policy version. On conflict, reload and review. Show success only after authoritative read-back.
- **Activity logs** — Store policy changes and audit events in one transaction or use a durable transactional outbox. Restrict audit access and record exports. Capture UTC time, opaque actor and target IDs, tenant, service, action, outcome, safe code, policy version, duration and request ID. Exclude tokens, passwords, SQL, prompts, rows, document contents, raw paths and exception text. Test redaction and define retention, deletion and tamper detection using [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).
- **Monitoring** — Register approved service origins and fixed readiness paths server-side. Limit timeouts and response sizes. Refuse arbitrary probe URLs and redirects. Show availability, last successful contact, policy freshness, job backlog and audit delivery separately. A healthy probe cannot certify access enforcement.
- **Security** — Add session review and revocation, MFA status and alerts for repeated failures, privilege changes, unusual exports, stale policy and audit interruption. Assign an owner, severity, acknowledgement and escalation path. Send minimal metadata to an approved channel. Test delivery and recovery with synthetic events.

## Build in stages

| Order | Implementation and owner | Exit condition |
| --- | --- | --- |
| 1 | Platform backend inventories every HTTP method, direct service port, proxy, worker and download. Start with [accounts](../../../../backend/datastream_accounts.py), [Hub identity](../../../../frontend/frontend/src/hubIdentity.cjs) and [staging](../../../../launch_readiness/staging.py). Classify each route as public, authenticated or unavailable in shared mode. | Automated route inventory fails on an unclassified endpoint. Shared mode cannot start with a trusted-desktop bypass. |
| 2 | Identity and Devstream owners introduce shared sign-in, central policy checks and scoped storage. Cover `/api/upload`, `/api/datahub/*`, `/api/analytics/*`, `/api/export` and `/api/decision/*` first, then every remaining route. | Direct and proxied requests produce equivalent decisions. Disable, expiry and recovery tests pass across browser, API and workers. |
| 3 | Admin and Publishing owners extend the [admin API](../../../../backend/datastream_admin.py), [existing UI](../../../../frontend/frontend/src/components/layout/AdminPortal.jsx) and [publication store](../../../../publishing_portal/backend/snapshots.py). Add durable audit, access review and session controls. | Concurrent writes, denied access, interrupted storage and restore are tested. Existing owner, recipient and withdrawal rules hold. |
| 4 | Each companion owner registers its identity mapping, supported actions, resource IDs, policy version, revocation acknowledgement, readiness probe and redacted event contract. Pilot [one cross-app workflow](datastream_business_integration_goal.md). | Show each integration as link only, demo, unconfigured or enforced according to evidence. Withhold unsupported controls. Repeat this onboarding for every new app. |

Roll out in a disposable environment first. Keep changes independently reversible. On a failed rollout, isolate the affected integration, preserve audit records and restore a verified configuration. Keep shared access closed until revocations have been reconciled. Never fall back to desktop trust for a shared deployment.

## Verify enforcement

Run the [existing baseline](../../../../launch_readiness/admin.md#reproduction-commands) from the repository root with isolated profiles and synthetic data.

```powershell
python -m pytest -q tests/test_datastream_local.py tests/test_devstream_portal_integration.py tests/launch_checks
$env:CI = "true"
npm --prefix frontend/frontend test -- --watchAll=false --runInBand --testTimeout=45000 --runTestsByPath src/components/layout/AdminPortal.test.jsx src/components/layout/PlatformHub.test.jsx
```

Run `python -m launch_readiness.release` only in a clean disposable checkout with the [release prerequisites](../../../../launch_readiness/README.md). These checks establish the local baseline. Add the following acceptance tests for each proposed integration before enabling shared access.

- [ ] Exercise an allowed action, a disallowed action, a different owner's object, a foreign tenant, an expired session and an anonymous request through each entry point. Verify no unauthorized data or side effects.
- [ ] Reject missing CSRF protection, forged roles, stale policy updates and simultaneous last-admin removal. Switch accounts during a slow request and confirm the previous response is discarded.
- [ ] Revoke access with a page open, a job queued and a download pending. Retry old links and cached requests before and after restart. Verify unrelated users retain access.
- [ ] Interrupt the identity service, companion, audit store and alert channel separately. Confirm accurate status, safe failures, recovery and redaction using distinct synthetic markers.
- [ ] Restore a backup in isolation. Reconcile newer revocations and withdrawals, invalidate restored sessions and repeat the denial checks. Confirm the original desktop launcher and saved work still function.

Record the app, build, environment, test identity, resource scope, expected and observed decision, redacted request ID, owner and unresolved gaps. Keep unverified integrations out of shared use. Final browser acceptance belongs to the user.
