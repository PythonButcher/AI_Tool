Goal: Connect the Data Hub and Analytics report actions to the Devstream review-and-release workflow so a publisher can share an approved Excel workbook or SSRS 2016 RDL definition in the private Publishing Portal.

## User Outcome

The publisher can review the exact source revision, selected columns, filters, report title, format and recipient, submit through the Portal, and get a real report link after receiving a confirmed release. A reader can open and download the approved output independently of Devstream.

## Scope

**Current Step**: Step 1: Connect the Devstream publisher workflow
**Target Files**: Use the [bounded Gemini handoff](../ai_hand_off/devstream_report_publishing.md) for the shared Devstream publishing flow, Data Hub and Analytics entry points, and local proxy routing.
**Step Acceptance**: A publisher reviews the server-confirmed scope, format, recipient and rows before submitting. The interface displays Portal links after a 201 receipt and preserves the same review during an uncertain retry.
**Step Verification**: Run the handoff's focused React tests and Devstream build. Return the changed files and evidence to Codex.
**Next Step**: Codex reviews the returned frontend and verifies Devstream-to-Portal publishing across the two accounts.
**Continuation Rule**: Proceed with integration review when the user returns the implementation and its verification evidence from the designated Gemini session.
**Stop Condition**: Wait for the user's handoff return before reviewing frontend integration.

- [ ] **Step 1: Connect the Devstream publisher workflow** — [IN PROGRESS]
- [ ] **Step 2: Review and verify the Devstream-to-Portal integration** — [PENDING]

Preserve the existing Data Hub snapshot link, Analytics exports and Slipstream CSV workflow. Use the Hub's Datastream session and CSRF token. The Portal owns stored releases, current and pinned grants, and reader downloads.

## Contracts

Use the [Devstream producer contract](../contracts/devstream_report_publishing.md) for the review, paging and release requests. The [Portal reports contract](../contracts/publishing_portal_reports.md) defines the asset metadata, reader links and Portal receipt.

## Acceptance

Publish an approved Devstream-generated workbook and a supported RDL file through the real Portal while signed in as dev. In a separate user session, find both releases, open stable and pinned links, and verify approved values, asset bytes and access denial. Stop Devstream and confirm that the reader can still open and download both files. Preserve the existing snapshot and CSV workflows.

## Verification

Run the build and focused frontend tests named in the handoff. For integration review, run `python -m pytest -q tests/test_devstream_report_publishing.py tests/test_publishing_portal_snapshots.py tests/test_devstream_portal_integration.py tests/test_publishing_portal_reports.py`, the repository harness, active-gate validation and `git diff --check`. Use `tests/run_datastream_platform_browser.py` for the Windows disposable integration smoke.

## Owner And Control Return

The user starts the bounded handoff in the designated Gemini desktop conversation and returns the result to Codex. Codex owns integration review and the engineering results. The user owns final browser acceptance.
