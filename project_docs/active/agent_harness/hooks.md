# Harness Checks and Hooks

- `python .codex/hooks/agent_harness_check.py` validates harness syntax, navigation, active authorization, status, gate, and handoff integrity.
- Add `--phase-diff` when reconciling phase implementation with its recorded baseline. It checks accepted snapshots, allowed paths, and protected-file differences. It permits the same harness maintenance paths as the mutation hook. The governed frontend return also runs the phase audit.
- `python .codex/hooks/ci_harness_check.py` runs the default validator, focused hook tests, and the whitespace check. A standalone active-gate command is available for diagnosing gate errors. The default validator already calls it.
- `.codex/hooks/pre_tool_use_policy.py` is an optional Codex mutation hook. It evaluates structured edit targets, protects `GEMINI.md`, and applies phase path and frontend constraints to recognized writes. The listed harness maintenance targets can be edited under a direct user request independently of the current product phase. Shell safeguards cover recognized unsafe commands. The runtime sandbox and approval policy still apply.

The example TOML file is inactive until configured. Test changes against synthetic hook events before enabling them. Hooks report findings and never edit files.
