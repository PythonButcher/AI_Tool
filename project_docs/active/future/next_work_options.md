# Datastream next-work options

These are candidates for the next assignment. The [active gate](../active_gate/README.md) records the current decision and owner.

| Priority | Option | First deliverable |
| --- | --- | --- |
| 1 | **Report Bookmarks** | Let a reader save and reopen a private Portal report from the Reader Workspace. Use the existing publication and version links and let the Portal recheck access on every open. |
| 2 | **Finish Semantic Model Builder review** | Resume the [Codex integration review](../semantic_models/frontend_review_checkpoint.md) of the returned editor. Verify the Data Hub entry, named revision save and reopen, and recovery from stale edits before returning it for browser acceptance. |
| 3 | **Manage published releases** | Add a publisher path for withdrawing a release. Define what happens in the Library and on both stable and pinned links, then verify access behavior against the [snapshot contract](../contracts/publishing_portal_table_snapshot.md). |
| 4 | **Pilot real sign-in** | Define how one identity provider supplies tenant, account and publish permissions to both Hub and Portal. Prove the mapping and sign-out behavior with one publisher and one reader before moving beyond local test accounts. |
| 5 | **Publish a governed Analytics result** | Define and implement one server-approved Analytics table snapshot. Carry the exact source, measure and filter scope from the query into the release. The local pilot already publishes selected source rows. |

For visible product work, start with **Report Bookmarks**. It connects the Reader Workspace to reports people already have access to and uses the Portal's existing link and permission behavior.
