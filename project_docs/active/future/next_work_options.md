# Datastream next-work options

These are candidates for the next assignment. The [active gate](../active_gate/README.md) governs Devstream report publishing from the [Portal-first implementation plan](codex/publishing_portal_reports_rebuild.md).

| Priority | Option | First deliverable |
| --- | --- | --- |
| 1 | **Finish Semantic Model Builder review** | Resume the [Codex integration review](../semantic_models/frontend_review_checkpoint.md) of the returned editor. Verify the Data Hub entry, named revision save and reopen, and recovery from stale edits before returning it for browser acceptance. |
| 2 | **Manage published releases** | Add a publisher path for withdrawing a release. Define what happens in Reports and on both stable and pinned links, then verify access behavior against the [snapshot contract](../contracts/publishing_portal_table_snapshot.md). |
| 3 | **Pilot real sign-in** | Define how one identity provider supplies tenant, account and publish permissions to both Hub and Portal. Prove the mapping and sign-out behavior with one publisher and one reader before moving beyond local test accounts. |
| 4 | **Publish a governed Analytics result** | Define and implement one server-approved Analytics table snapshot. Carry the exact source, measure and filter scope from the query into the release. The local pilot already publishes selected source rows. |

Revisit Report Bookmarks after the signed-in library and report view are in use.
