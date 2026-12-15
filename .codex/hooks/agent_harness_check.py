"""Validate the repo-local harness and optionally audit the active phase diff."""

from __future__ import annotations

import argparse

from harness_validation import run_repository_checks


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase-diff", action="store_true", help="Audit changed paths against the recorded phase baseline.")
    args = parser.parse_args()
    errors = run_repository_checks(include_phase_diff=args.phase_diff)
    if errors:
        print("Agent harness check failed:")
        for error in errors:
            print(f"- {error}")
        return 1

    print("Agent harness check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
