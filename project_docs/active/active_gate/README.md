Goal: Open local Slipstream from the Datastream hub.

## User Outcome

On a computer running both apps, people can open Slipstream from the hub and return to Datastream in the same browser tab.

## Scope

**Target Files**: PlatformHub, hub catalog copy, App tests, and the root README.

## Contracts

The exact build setting `REACT_APP_ENABLE_LOCAL_SLIPSTREAM=true` enables a native link to `http://localhost:5173/` on the approved hub hosts. The link opens in the current tab and suppresses the referrer. Slipstream's Datastream link navigates to `http://localhost:3000/` in the current tab. Both destinations are fixed and carry zero context fields.

## Acceptance

Check opt-in, default and non-local states, keyboard access, the fixed URLs, browser Back, and existing Devstream navigation. The tab count stays the same throughout launch and return.

## Verification

Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand src/components/layout/PlatformHub.test.jsx src/App.test.jsx`, `npm --prefix frontend/frontend run build`, `python .codex/hooks/ci_harness_check.py`, and `git diff --check`.

## Owner And Control Return

Codex owns implementation and engineering verification. The user owns browser acceptance in chat.
