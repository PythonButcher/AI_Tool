---
name: project-phase-transition
description: Close or transition a Datastream phase, archive the affected records, and prepare the next active gate when authorized.
---

# Project Phase Transition

1. Read current status, authorization, the gate, and the relevant roadmap or handoff. Verify the outgoing gate's acceptance evidence. Preserve the user's final browser decision in chat.
2. Review the records linked from the outgoing gate and any references to files being moved. Archive verified completed or superseded records with their content intact. Expand the search when links or ownership are unclear.
3. Update the gate, status, and authorization together. Keep one forward-looking goal and name the next owner and return point. Start the next phase only with direct user authority. If waiting on the user, record that next action.
4. Run `python .codex/hooks/agent_harness_check.py --phase-diff` to reconcile phase scope and `git diff --check`. Run the CI harness if hook code changed. Report the gate decision, evidence, and who acts next.
