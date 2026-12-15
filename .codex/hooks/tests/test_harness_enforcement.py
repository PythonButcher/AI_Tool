"""Focused positive and negative tests for AI Tool harness enforcement."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


HOOKS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HOOKS))

import check_active_gate  # noqa: E402
import harness_validation  # noqa: E402
import mutation_policy  # noqa: E402


def valid_authorization() -> dict[str, object]:
    return {
        "schema_version": 1,
        "authorized_work": {"name": "Test Work"},
        "authorization_state": "AUTHORIZED",
        "lifecycle_state": "IN PROGRESS",
        "authority_kind": "direct_user_instruction",
        "diff_baseline": "a" * 40,
        "allowed_paths": ["backend/**"],
        "review_only_allowed_paths": ["project_docs/active/reviews/**"],
        "codex_frontend_edits_allowed": False,
        "user_implementation_authorization": {
            "approved_by": "User",
            "approved_at": "2026-09-14",
            "evidence": "direct_user_instruction",
            "instruction": "Begin the named test phase.",
        },
    }


def status_text(**overrides: str) -> str:
    values = {
        "Current Gate": "Test Gate",
        "Roadmap Phase": "Phase 0 — Test Phase",
        "Phase State": "`IN PROGRESS`",
        "What This State Means": "Work is active.",
        "Current Milestone": "Step 1: Test enforcement",
        "Automatic Continuation": "`CONTINUE`",
        "Current Owner": "Codex",
        "Backend Readiness": "`implementation_required`",
        "Frontend Readiness": "`blocked_harness_phase`",
        "Required Action": "Execute the gate.",
        "Active Gate": "`project_docs/active/active_gate/README.md`",
        "Authorization Record": "`project_docs/active/status/phase_authorization.json`",
        "Roadmap": "`project_docs/active/agent_harness/README.md`",
        "Active Handoff": "None",
        "Latest Verification": "Focused test passed.",
    }
    values.update(overrides)
    fields = "\n".join(f"- **{name}**: {value}" for name, value in values.items())
    return f"# Status\n\n## Current Gate: Test Gate\n\n{fields}\n\n## Completion Rule\n\nAll checks pass.\n"


def gate_text(current: str = "Step 1: Test enforcement", second_state: str = "PENDING") -> str:
    second_checkbox = "x" if second_state == "COMPLETED" else " "
    return (
        "Goal: Exercise one test phase.\n\n## User Outcome\nSafe work.\n\n## Scope\n\n"
        f"**Current Step**: {current}\n\n"
        "**Target Files**: `backend/test.py`\n\n**Step Acceptance**: Tests pass.\n\n"
        "**Step Verification**: `python -m unittest`\n\n**Next Step**: Step 2: Finish checks\n\n"
        "**Continuation Rule**: Continue automatically while Codex remains the owner and the next step is executable.\n\n"
        "**Stop Condition**: Stop at acceptance.\n\n"
        "- [ ] **Step 1: Test enforcement** — [IN PROGRESS]\n"
        f"- [{second_checkbox}] **Step 2: Finish checks** — [{second_state}]\n\n"
        "## Contracts\nContract.\n\n## Acceptance\nPass.\n\n## Verification\nRun tests.\n\n"
        "## Owner And Control Return\nCodex.\n"
    )


class AuthorizationTests(unittest.TestCase):
    def test_valid_direct_user_authorization(self) -> None:
        errors: list[str] = []
        harness_validation.check_authorization(Path("."), valid_authorization(), errors)
        self.assertEqual(errors, [])

    def test_invalid_authorization_is_rejected(self) -> None:
        authorization = valid_authorization()
        authorization["authorization_state"] = "ASSUMED"
        authorization["codex_frontend_edits_allowed"] = "no"
        errors: list[str] = []
        harness_validation.check_authorization(Path("."), authorization, errors)
        self.assertTrue(any("REVIEW_ONLY or AUTHORIZED" in error for error in errors))
        self.assertTrue(any("must be a boolean" in error for error in errors))

    def test_review_only_diff_boundary_and_generated_exclusion(self) -> None:
        changed = {
            "project_docs/active/reviews/proposal.md",
            "backend/service.py",
            "frontend/frontend/node_modules/react/index.js",
            ".codex_tmp_py/site-packages/demo.py",
        }
        outside = harness_validation.paths_outside_patterns(changed, ["project_docs/active/reviews/**"])
        self.assertEqual(outside, ["backend/service.py"])

    def test_phase_diff_distinguishes_harness_maintenance_from_out_of_scope_work(self) -> None:
        errors: list[str] = []
        changed = {"AGENTS.md", "frontend/frontend/src/App.jsx"}
        with mock.patch.object(harness_validation, "_git_paths", return_value=changed):
            harness_validation.check_authorized_diff(Path("."), valid_authorization(), errors)
        self.assertEqual(errors, ["Changed paths exceed allowed_paths: frontend/frontend/src/App.jsx"])

    def test_phase_diff_reports_an_unreadable_baseline(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            subprocess.run(["git", "init", "--quiet"], cwd=root, check=True)
            errors: list[str] = []
            harness_validation.check_authorized_diff(root, valid_authorization(), errors)
        self.assertEqual(len(errors), 1)
        self.assertIn(f"Cannot audit phase diff with git diff --name-only {'a' * 40}", errors[0])

    def test_accepted_snapshot_rejects_changed_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            accepted = root / "accepted.md"
            accepted.write_text("changed", encoding="utf-8")
            snapshot = root / harness_validation.ACCEPTED_SNAPSHOT_RELATIVE
            snapshot.parent.mkdir(parents=True)
            snapshot.write_text(
                json.dumps({"schema_version": 1, "sha256": {"accepted.md": "0" * 64}}),
                encoding="utf-8",
            )
            authorization = {
                "authorization_state": "REVIEW_ONLY",
                "accepted_change_snapshot": harness_validation.ACCEPTED_SNAPSHOT_RELATIVE,
            }
            errors: list[str] = []
            accepted_paths = harness_validation._accepted_snapshot_paths(root, authorization, errors)
        self.assertNotIn("accepted.md", accepted_paths)
        self.assertTrue(any("changed after acceptance" in error for error in errors))


class ActiveGateTests(unittest.TestCase):
    def test_current_step_must_match_single_in_progress_item(self) -> None:
        errors: list[str] = []
        check_active_gate._validate_step_checklist(gate_text("Step 9: Drift"), errors)
        self.assertTrue(any("Current Step" in error for error in errors))

    def test_checklist_rejects_multiple_in_progress_items(self) -> None:
        errors: list[str] = []
        check_active_gate._validate_step_checklist(gate_text(second_state="IN PROGRESS"), errors)
        self.assertTrue(any("WIP=1" in error for error in errors))

    def test_gate_does_not_require_branch_or_phase_identifier(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            gate = root / "project_docs/active/active_gate"
            status = root / "project_docs/active/status"
            gate.mkdir(parents=True)
            status.mkdir(parents=True)
            gate.joinpath("README.md").write_text(gate_text(), encoding="utf-8")
            status.joinpath("phase_authorization.json").write_text(json.dumps(valid_authorization()), encoding="utf-8")
            errors = check_active_gate.validate_active_gate(gate, root)
        self.assertEqual(errors, [])


class StatusAndHandoffTests(unittest.TestCase):
    def _status_root(self, text: str) -> tempfile.TemporaryDirectory[str]:
        temporary = tempfile.TemporaryDirectory()
        root = Path(temporary.name)
        path = root / harness_validation.STATUS_RELATIVE
        path.parent.mkdir(parents=True)
        path.write_text(text, encoding="utf-8")
        return temporary

    def test_codex_in_progress_requires_continue(self) -> None:
        temporary = self._status_root(status_text(**{"Automatic Continuation": "`WAIT_FOR_USER`"}))
        with temporary:
            errors: list[str] = []
            harness_validation.check_execution_status(Path(temporary.name), valid_authorization(), errors)
        self.assertTrue(any("requires Automatic Continuation `CONTINUE`" in error for error in errors))

    def test_antigravity_owner_requires_ready_handoff(self) -> None:
        temporary = self._status_root(status_text(**{"Current Owner": "Antigravity", "Automatic Continuation": "`WAIT_FOR_AGENT`"}))
        with temporary:
            root = Path(temporary.name)
            (root / "project_docs/active/ai_hand_off").mkdir(parents=True)
            errors: list[str] = []
            harness_validation.check_handoffs(root, "Antigravity", "blocked_harness_phase", errors)
        self.assertTrue(any("requires backend_contract_ready" in error for error in errors))
        self.assertTrue(any("exactly one" in error for error in errors))

    def test_gemini_handoff_waits_for_user_and_requires_a_bounded_assignment(self) -> None:
        temporary = self._status_root(status_text(**{"Current Owner": "Gemini", "Automatic Continuation": "`WAIT_FOR_USER`"}))
        with temporary:
            root = Path(temporary.name)
            errors: list[str] = []
            harness_validation.check_execution_status(root, valid_authorization(), errors)
            self.assertEqual(errors, [])
            harness_validation.check_handoffs(root, "Gemini", "backend_contract_ready", errors)
            self.assertEqual(errors, ["Gemini ownership requires exactly one bounded active handoff."])

    def test_repair_requires_visible_blocker(self) -> None:
        temporary = self._status_root(status_text(**{"Active Handoff": "`project_docs/active/ai_hand_off/repair.md`"}))
        with temporary:
            root = Path(temporary.name)
            handoffs = root / "project_docs/active/ai_hand_off"
            handoffs.mkdir(parents=True)
            handoffs.joinpath("repair.md").write_text("Goal: Repair UI.\n", encoding="utf-8")
            errors: list[str] = []
            harness_validation.check_handoffs(root, "Antigravity", "frontend_repair_only", errors)
        self.assertTrue(any("REPAIR REQUIRED" in error for error in errors))

    def test_repair_requires_specific_proof(self) -> None:
        errors = harness_validation.validate_repair_handoff(
            "Goal: Repair the stage save.\n\nREPAIR REQUIRED\n\n## Repair Blocker\n"
        )
        self.assertTrue(any("Observed Source" in error for error in errors))
        self.assertTrue(any("Regression Test" in error for error in errors))

    def test_repair_rejects_recycled_long_handoff(self) -> None:
        text = "Goal: Repair the stage save.\nREPAIR REQUIRED\n## Repair Blocker\n" + "Background.\n" * 120
        self.assertTrue(any("exceeds 120 lines" in error for error in harness_validation.validate_repair_handoff(text)))

    def test_repair_return_requires_named_test(self) -> None:
        temporary = self._status_root(status_text())
        with temporary:
            root = Path(temporary.name)
            errors = harness_validation.validate_repair_test(
                root,
                "**Regression Test**: `frontend/frontend/src/Feature.test.jsx` — `open-context-survives-header-save`; assert the blocked action stays disabled.\n",
            )
            self.assertTrue(any("Named repair regression test is missing" in error for error in errors))
            test_file = root / "frontend/frontend/src/Feature.test.jsx"
            test_file.parent.mkdir(parents=True)
            test_file.write_text("it('open-context-survives-header-save', () => { expect(saveButton).toBeDisabled(); });\n", encoding="utf-8")
            self.assertEqual(harness_validation.validate_repair_test(root, "**Regression Test**: `frontend/frontend/src/Feature.test.jsx` — `open-context-survives-header-save`; assert the blocked action stays disabled.\n"), [])


class FrontendHandoffIntegrityTests(unittest.TestCase):
    def _repository(self) -> tuple[tempfile.TemporaryDirectory[str], Path, Path]:
        temporary = tempfile.TemporaryDirectory()
        root = Path(temporary.name)
        source = root / "frontend/frontend/src/Feature.jsx"
        style = root / "frontend/frontend/src/Feature.css"
        source.parent.mkdir(parents=True)
        source.write_text("export default function Feature() {\n  return <div>Ready</div>;\n}\n", encoding="utf-8")
        style.write_text(".feature {\n  color: blue;\n}\n", encoding="utf-8")
        subprocess.run(["git", "init", "-q"], cwd=root, check=True)
        subprocess.run(["git", "add", "."], cwd=root, check=True)
        subprocess.run(
            ["git", "-c", "user.name=Harness", "-c", "user.email=harness@example.test", "commit", "-qm", "baseline"],
            cwd=root,
            check=True,
        )
        handoff = root / "handoff.md"
        handoff.write_text(
            "## User Value\n\nUsers can see the current feature state and understand what action comes next.\n\n## Scope\n\n"
            "Target files:\n\n"
            "- `frontend/frontend/src/Feature.jsx`\n"
            "- `frontend/frontend/src/Feature.css`\n\n"
            "**Required Change Coverage**: all target files\n\n"
            "**Maximum Diff Lines**: 40\n\n"
            "**Inline Styles**: forbidden\n\n"
            "**Async Mutation**: no\n\n"
            "**Preserved Controls**: Keep the existing feature control available. Test: assert it remains visible after rendering.\n",
            encoding="utf-8",
        )
        return temporary, root, handoff

    def test_handoff_requires_plain_english_user_value(self) -> None:
        self.assertTrue(any("User Value" in error for error in harness_validation.validate_user_value("Goal: Build a feature.\n")))
        self.assertEqual(
            harness_validation.validate_user_value("## User Value\n\nPrepare Data will show columns with missing values and explain available fixes. Applying a fix comes later.\n"),
            [],
        )

    def test_return_requires_durable_changes_to_required_targets(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertTrue(any("no durable source diff" in error for error in errors))

    def test_async_handoff_requires_failure_and_regression_scenarios(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            handoff.write_text(
                handoff.read_text(encoding="utf-8").replace("**Async Mutation**: no", "**Async Mutation**: yes"),
                encoding="utf-8",
            )
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=False)
        self.assertTrue(any("Async Mutation Acceptance" in error for error in errors))

    def test_async_handoff_accepts_concrete_scenarios(self) -> None:
        scenarios = "\n".join(
            f"**{label}**: Keep state safe while the request settles. Test: assert the expected state after a deferred response."
            for label in harness_validation.ASYNC_MUTATION_SCENARIOS
        )
        errors = harness_validation.validate_async_mutation_handoff(
            "**Async Mutation**: yes\n"
            "**Preserved Controls**: Keep the existing feature control visible. Test: assert it remains visible.\n"
            "## Async Mutation Acceptance\n\n" + scenarios + "\n"
        )
        self.assertEqual(errors, [])

    def test_valid_bounded_changes_pass(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            (root / "frontend/frontend/src/Feature.jsx").write_text(
                "export default function Feature() {\n  return <div className=\"feature\">Ready</div>;\n}\n",
                encoding="utf-8",
            )
            (root / "frontend/frontend/src/Feature.css").write_text(
                ".feature {\n  color: blue;\n  font-weight: 600;\n}\n",
                encoding="utf-8",
            )
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertEqual(errors, [])

    def test_empty_target_is_rejected_before_return(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            (root / "frontend/frontend/src/Feature.jsx").write_text("", encoding="utf-8")
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertTrue(any("missing or empty" in error for error in errors))

    def test_planned_new_target_may_be_absent_before_work_but_not_on_return(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            with handoff.open("a", encoding="utf-8") as stream:
                stream.write("- `frontend/frontend/src/NewFeature.jsx`\n")
            start_errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=False)
            return_errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertFalse(any("NewFeature.jsx" in error for error in start_errors))
        self.assertTrue(any("NewFeature.jsx" in error and "missing or empty" in error for error in return_errors))

    def test_scope_coverage_and_inline_style_are_rejected(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            (root / "frontend/frontend/src/Feature.jsx").write_text(
                "export default () => <div style={{ color: 'red' }}>X</div>;\n",
                encoding="utf-8",
            )
            (root / "frontend/frontend/src/Other.jsx").write_text("export default null;\n", encoding="utf-8")
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertTrue(any("Required frontend target changes are missing" in error for error in errors))
        self.assertTrue(any("exceed the active handoff targets" in error for error in errors))
        self.assertTrue(any("forbids newly added inline style" in error for error in errors))

    def test_oversized_diff_is_rejected(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            (root / "frontend/frontend/src/Feature.jsx").write_text(
                "\n".join(f"export const value{i} = {i};" for i in range(45)) + "\n",
                encoding="utf-8",
            )
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertTrue(any("exceeding its 40-line budget" in error for error in errors))

    def test_css_and_tests_do_not_consume_implementation_diff_budget(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            test_file = root / "frontend/frontend/src/Feature.test.jsx"
            test_file.write_text("it('renders', () => {});\n", encoding="utf-8")
            subprocess.run(["git", "add", "."], cwd=root, check=True)
            subprocess.run(
                ["git", "-c", "user.name=Harness", "-c", "user.email=harness@example.test", "commit", "-qm", "add test"],
                cwd=root,
                check=True,
            )
            with handoff.open("a", encoding="utf-8") as stream:
                stream.write("- `frontend/frontend/src/Feature.test.jsx`\n")
            (root / "frontend/frontend/src/Feature.jsx").write_text(
                "export default function Feature({ pct = '50%' }) {\n"
                "  return <div className=\"feature\" style={{ '--progress': pct }}>Ready</div>;\n"
                "}\n",
                encoding="utf-8",
            )
            (root / "frontend/frontend/src/Feature.css").write_text(
                "\n".join(f".feature-step-{i} {{ opacity: 1; }}" for i in range(80)) + "\n",
                encoding="utf-8",
            )
            test_file.write_text(
                "\n".join(f"it('case {i}', () => {{}});" for i in range(80)) + "\n",
                encoding="utf-8",
            )
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertEqual(errors, [])

    def test_modular_component_targets_up_to_twelve_and_unbounded_budget_pass(self) -> None:
        temporary, root, handoff = self._repository()
        with temporary:
            text = handoff.read_text(encoding="utf-8").replace("**Maximum Diff Lines**: 40", "**Maximum Diff Lines**: none")
            text = text.replace("**Required Change Coverage**: all target files", "**Required Change Coverage**: only the named required subset")
            extra_targets = []
            for i in range(1, 9):
                rel = f"frontend/frontend/src/Part{i}.jsx"
                (root / rel).write_text(f"export function Part{i}() {{ return <span>{i}</span>; }}\n", encoding="utf-8")
                extra_targets.append(f"- `{rel}`")
            handoff.write_text(text + "\n" + "\n".join(extra_targets) + "\n", encoding="utf-8")
            (root / "frontend/frontend/src/Feature.jsx").write_text(
                "export default function Feature() {\n  return <div className=\"feature\">Updated</div>;\n}\n",
                encoding="utf-8",
            )
            errors = harness_validation.validate_frontend_handoff_worktree(root, handoff, require_changes=True)
        self.assertEqual(errors, [])


class MutationPolicyTests(unittest.TestCase):
    def test_frontend_read_is_allowed(self) -> None:
        event = {"tool_name": "Read", "tool_input": {"file_path": "frontend/frontend/src/App.jsx"}}
        self.assertIsNone(mutation_policy.evaluate_event(event))

    def test_frontend_mutation_is_denied_without_permission(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            authorization = Path(temporary) / "authorization.json"
            value = valid_authorization()
            value["allowed_paths"] = ["frontend/frontend/src/**"]
            authorization.write_text(json.dumps(value), encoding="utf-8")
            event = {"tool_name": "apply_patch", "tool_input": "*** Update File: frontend/frontend/src/App.jsx"}
            with mock.patch.object(mutation_policy, "AUTHORIZATION_PATH", authorization):
                reason = mutation_policy.evaluate_event(event)
        self.assertIn("frontend mutations are not authorized", reason or "")

    def test_gemini_file_is_always_protected(self) -> None:
        event = {"tool_name": "Write", "tool_input": {"file_path": "GEMINI.md", "content": "x"}}
        self.assertIn("GEMINI.md", mutation_policy.evaluate_event(event) or "")

    def test_patch_references_are_not_edit_targets(self) -> None:
        event = {
            "tool_name": "apply_patch",
            "tool_input": {"patch": "*** Update File: AGENTS.md\n+Preserve GEMINI.md and frontend/frontend/src/App.jsx."},
        }
        with mock.patch.object(mutation_policy, "_authorization", return_value=valid_authorization()) as authorization:
            self.assertIsNone(mutation_policy.evaluate_event(event))
        authorization.assert_not_called()

    def test_harness_maintenance_does_not_authorize_a_product_change(self) -> None:
        event = {
            "tool_name": "apply_patch",
            "tool_input": "*** Update File: AGENTS.md\n*** Update File: publishing_portal/src/App.jsx",
        }
        with mock.patch.object(mutation_policy, "_authorization", return_value=valid_authorization()):
            reason = mutation_policy.evaluate_event(event)
        self.assertIn("frontend mutations are not authorized", reason or "")

    def test_patch_move_checks_destination(self) -> None:
        event = {"tool_name": "apply_patch", "tool_input": "*** Update File: AGENTS.md\n*** Move to: docs/../GEMINI.md"}
        self.assertIn("GEMINI.md", mutation_policy.evaluate_event(event) or "")

    def test_python_file_read_is_allowed(self) -> None:
        event = {"tool_name": "Bash", "tool_input": {"command": "python -c \"print(open('frontend/frontend/src/App.jsx').read())\""}}
        self.assertIsNone(mutation_policy.evaluate_event(event))


class NavigationAndSkillTests(unittest.TestCase):
    def test_missing_active_links_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            status = root / harness_validation.STATUS_RELATIVE
            status.parent.mkdir(parents=True)
            status.write_text(status_text(), encoding="utf-8")
            (root / "project_docs/INDEX.md").parent.mkdir(parents=True, exist_ok=True)
            (root / "project_docs/INDEX.md").write_text("No active links.\n", encoding="utf-8")
            errors: list[str] = []
            harness_validation.check_navigation_and_stale_paths(root, errors)
        self.assertTrue(any("missing active link" in error for error in errors))

    def test_stale_status_path_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / ".agents/skills/demo").mkdir(parents=True)
            (root / ".gemini/skills").mkdir(parents=True)
            (root / ".agents/skills/demo/SKILL.md").write_text(
                "project_docs/active/status/decision_intelligence_execution_status.md", encoding="utf-8"
            )
            errors: list[str] = []
            harness_validation.check_navigation_and_stale_paths(root, errors)
        self.assertTrue(any("Stale status path" in error for error in errors))

    def test_malformed_skill_manifest_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / ".agents/skills/broken").mkdir(parents=True)
            (root / ".gemini/skills").mkdir(parents=True)
            (root / ".agents/skills/broken/SKILL.md").write_text("# Missing frontmatter\n", encoding="utf-8")
            errors: list[str] = []
            harness_validation.check_skill_manifests(root, errors)
        self.assertTrue(any("malformed frontmatter" in error for error in errors))


if __name__ == "__main__":
    unittest.main()
