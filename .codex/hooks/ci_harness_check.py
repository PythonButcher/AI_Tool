"""Run AI Tool's provider-neutral repository harness checks in CI order."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def _run(command: list[str]) -> int:
    print("+ " + " ".join(command), flush=True)
    result = subprocess.run(command, cwd=ROOT, check=False)
    if result.returncode:
        print(f"Harness command failed with exit code {result.returncode}.")
    return result.returncode


def main() -> int:
    commands = (
        [sys.executable, ".codex/hooks/agent_harness_check.py"],
        [sys.executable, "-m", "unittest", "discover", "-s", ".codex/hooks/tests", "-p", "test_*.py"],
        [sys.executable, "-m", "unittest", "tests.test_agent_harness_policy"],
        ["git", "diff", "--check"],
    )
    for command in commands:
        exit_code = _run(command)
        if exit_code:
            return exit_code
    print("Provider-neutral CI harness check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
