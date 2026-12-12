---
name: project-doc-cleanup
description: Simplify Datastream documentation, repair navigation, and archive verified stale records when the user asks.
---

# Project Documentation Cleanup

1. Start with the affected navigation, status, or gate. Identify the documents that actually describe current work and the references that depend on them.
2. Consolidate duplicated guidance at its owner. Archive verified completed records when they stop describing current work. Preserve their contents and repair links from active documents. Expand the search only when there is evidence of wider drift.
3. Validate changes with `python .codex/hooks/agent_harness_check.py` and `git diff --check`. Report meaningful changes and any unresolved conflict.
