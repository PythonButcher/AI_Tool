"""Authorization-aware PreToolUse mutation policy for AI Tool."""

from __future__ import annotations

import fnmatch
import json
import posixpath
import re
import sys
from pathlib import Path
from typing import Any, Iterable


ROOT = Path(__file__).resolve().parents[2]
AUTHORIZATION_PATH = ROOT / "project_docs/active/status/phase_authorization.json"
MUTATION_TOOLS = {"apply_patch", "edit", "write"}
SHELL_TOOLS = {"bash", "shell", "exec_command", "powershell"}
DESTRUCTIVE_PATTERNS = (
    (r"\bgit\s+reset\s+--hard\b", "git reset --hard can discard user work."),
    (r"\bgit\s+checkout\b[^\r\n]*\s--\s", "git checkout with path restoration can discard user work."),
    (r"\bgit\s+restore\b", "git restore can discard user work."),
    (r"\brm\s+-[^\r\n]*r[^\r\n]*f\b", "Recursive forced removal is blocked."),
    (r"\bRemove-Item\b(?=[^\r\n]*\b-Recurse\b)(?=[^\r\n]*\b-Force\b)", "Recursive forced removal is blocked."),
)
SHELL_MUTATION_PATTERN = re.compile(
    r"\b(Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|"
    r"git\s+(?:add|commit|mv|rm))\b",
    re.IGNORECASE | re.DOTALL,
)
DIRECT_SOURCE_REDIRECTION = re.compile(
    r"(?:>|>>)\s*['\"]?(?:frontend[\\/]+frontend[\\/]+src|backend|tests)[\\/]",
    re.IGNORECASE,
)
UNSAFE_SCRIPT_WRITE = re.compile(
    r"(?:\bopen\s*\([^)]*,\s*['\"](?:w|a|x)[+bt]*['\"]|"
    r"\.open\s*\(\s*['\"](?:w|a|x)[+bt]*['\"]|\.write_(?:text|bytes)\s*\()",
    re.IGNORECASE | re.DOTALL,
)
FRONTEND_PATTERNS = ("frontend/frontend/src/**", "publishing_portal/src/**", "publishing_portal/test/**", "publishing_portal/vite.config.js")
HARNESS_MAINTENANCE_PATTERNS = (
    "AGENTS.md",
    ".agents/skills/project-phase-transition/**",
    ".codex/hooks/**",
    ".codex/skills/project-implementation-orchestrator/**",
    ".codex/skills/project-doc-cleanup/**",
    "tests/test_agent_harness_policy.py",
    "project_docs/INDEX.md",
    "project_docs/active/README.md",
    "project_docs/active/codex_harness_engineering.md",
    "project_docs/active/agent_harness/**",
    "project_docs/active/rules/CODEX_FRONTEND_GUARDRAIL_READ_FIRST.md",
    "project_docs/active/rules/DOCUMENTATION_GOVERNANCE.md",
)
GENERATED_PATTERNS = (
    ".codex_tmp_py/**",
    "**/__pycache__/**",
    "**/node_modules/**",
    "**/site-packages/**",
    "frontend/frontend/dist/**",
)


def _deny(reason: str) -> None:
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}, separators=(",", ":")))


def _load_event() -> dict[str, Any]:
    raw = sys.stdin.read().strip()
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        _deny("Hook input was not valid JSON; mutation safety could not be evaluated.")
        return {}
    return value if isinstance(value, dict) else {}


def _flatten_strings(value: object) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        result: list[str] = []
        for item in value.values():
            result.extend(_flatten_strings(item))
        return result
    if isinstance(value, list):
        result = []
        for item in value:
            result.extend(_flatten_strings(item))
        return result
    return []


def _normalized(path: str) -> str:
    value = posixpath.normpath(path.strip().strip("'\"").replace("\\", "/"))
    root_text = ROOT.as_posix().rstrip("/") + "/"
    if value.casefold().startswith(root_text.casefold()):
        value = value[len(root_text):]
    return value


def _edit_paths(tool_input: object, tool_name: str) -> set[str]:
    paths: set[str] = set()
    if isinstance(tool_input, dict):
        for key in ("file_path", "path", "target", "destination"):
            value = tool_input.get(key)
            if isinstance(value, str):
                paths.add(_normalized(value))
    if tool_name == "apply_patch":
        for patch in _flatten_strings(tool_input):
            for match in re.finditer(
                r"^\*\*\* (?:(?:Add|Update|Delete) File|Move to):[ \t]*(.+)$",
                patch,
                flags=re.MULTILINE,
            ):
                paths.add(_normalized(match.group(1)))
    return paths


def _shell_paths(text: str) -> set[str]:
    path_pattern = re.compile(
        r"(?<![A-Za-z0-9_.-])((?:\.?[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9_-]+)?)"
    )
    return {
        path for match in path_pattern.finditer(text)
        if not _allowed(path := _normalized(match.group(1)), GENERATED_PATTERNS)
    }


def _authorization() -> dict[str, Any] | None:
    try:
        value = json.loads(AUTHORIZATION_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def _allowed(path: str, patterns: Iterable[str]) -> bool:
    return any(fnmatch.fnmatch(path, pattern) for pattern in patterns)


def evaluate_event(event: dict[str, Any]) -> str | None:
    """Return a denial reason, or None when the event may continue."""
    tool_name = str(event.get("tool_name") or "").casefold()
    tool_input = event.get("tool_input")
    if tool_name in MUTATION_TOOLS:
        paths = _edit_paths(tool_input, tool_name)
        if not paths:
            return "Could not identify the edit target. Use an explicit file path."
    elif tool_name in SHELL_TOOLS:
        command = tool_input.get("command") if isinstance(tool_input, dict) else tool_input
        if not isinstance(command, str):
            return None
        for pattern, reason in DESTRUCTIVE_PATTERNS:
            if re.search(pattern, command, flags=re.IGNORECASE):
                return reason
        if UNSAFE_SCRIPT_WRITE.search(command):
            return "Dynamic or direct Python writes are blocked because write mode truncates files; use apply_patch for reviewable repository edits."
        if DIRECT_SOURCE_REDIRECTION.search(command):
            return "Shell redirection into source or tests is blocked; use apply_patch for reviewable repository edits."
        if not SHELL_MUTATION_PATTERN.search(command):
            return None
        if re.search(r"\bGEMINI\.md\b", command, flags=re.IGNORECASE):
            return "Project policy forbids shell mutations of GEMINI.md."
        paths = _shell_paths(command)
    else:
        return None
    if any(Path(path).name.casefold() == "gemini.md" for path in paths):
        return "Project policy forbids creating, editing, moving, restoring, or deleting any GEMINI.md file."
    phase_paths = {path for path in paths if not _allowed(path, HARNESS_MAINTENANCE_PATTERNS)}
    if not phase_paths:
        return None
    authorization = _authorization()
    if authorization is None:
        return "Canonical phase authorization is missing or invalid; repository mutation is blocked."
    patterns_key = "review_only_allowed_paths" if authorization.get("authorization_state") == "REVIEW_ONLY" else "allowed_paths"
    patterns = authorization.get(patterns_key)
    if not isinstance(patterns, list) or not all(isinstance(item, str) for item in patterns):
        return f"Canonical {patterns_key} is invalid; repository mutation is blocked."
    frontend_paths = [path for path in phase_paths if _allowed(path, FRONTEND_PATTERNS)]
    if frontend_paths and authorization.get("codex_frontend_edits_allowed") is not True:
        return "Codex frontend mutations are not authorized by the canonical phase record."
    outside = sorted(path for path in phase_paths if not _allowed(path, patterns))
    if outside:
        return f"Mutation exceeds the canonical {patterns_key}: {', '.join(outside)}"
    protected = {
        "project_docs/active/active_gate/README.md",
        "project_docs/active/status/phase_authorization.json",
        "project_docs/active/status/accepted_change_snapshot.json",
    }
    if phase_paths.intersection(protected) and authorization.get("authorization_state") != "AUTHORIZED":
        return "Active gate and authorization authority may change only during explicitly authorized implementation."
    return None


def main() -> int:
    event = _load_event()
    reason = evaluate_event(event)
    if reason:
        _deny(reason)
    return 0
