Goal: Open local Slipstream from the Datastream hub.

## User Outcome

On a computer running both apps, the hub opens Slipstream in a new tab. An analyst can compare an exported ledger in Devstream and use a transaction ID to find its original source in Slipstream.

## Scope

**Target Files**: PlatformShell, PlatformHub, the hub CSS and catalog copy, App tests, and the root README.

## Contracts

The exact build setting `REACT_APP_ENABLE_LOCAL_SLIPSTREAM=true` enables a native link to `http://localhost:5173/` on the approved hub hosts. The link uses `target="_blank"` and `rel="noopener noreferrer"`. The URL carries zero context fields. The hub shows startup guidance and the user starts Slipstream separately.

## Acceptance

Check opt-in, default and non-local states, keyboard access, the fixed URL, and existing Devstream navigation. For the ledger pilot, export the built-in sample from Slipstream, compare its count and signed total in Devstream, and locate the credit by transaction ID in Slipstream.

## Verification

Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand src/components/layout/PlatformHub.test.jsx src/App.test.jsx`, `npm --prefix frontend/frontend run build`, `python .codex/hooks/ci_harness_check.py`, and `git diff --check`.

## Owner And Control Return

Codex owns implementation and engineering verification. The user owns browser acceptance in chat.
