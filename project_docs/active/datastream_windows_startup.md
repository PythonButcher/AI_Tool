# Datastream Windows startup

## Phase 1 — One-click local startup

Double-click `Launch-Datastream.cmd` from the checkout. The launcher starts the Hub, Devstream API, Publishing service, Portal, Slipstream frontend and API, and Context Ledger frontend and API. Both `dev` and `user` can open Context Ledger from their application list. The desktop launcher runs Context Ledger's temporary demo workspace on ports `5273` and `8273`. The Datastream sign-in grants access to the Hub link. Inside Context Ledger the demo uses its own fixture identity and sample data.

The existing Python launcher already knows how to start the services, keep their logs private, check API and sign-in readiness, and stop its children. The Windows entrypoint runs that launcher without service consoles and opens the Hub through the Windows default browser once the complete stack is ready. Tools open when selected from the Hub and keep the existing local accounts and `localhost` URLs.

The launcher uses the installed Python and Node.js runtimes and prepares missing project dependencies automatically. Context Ledger dependency setup uses `uv` and `pnpm`. On first launch the launcher creates local test accounts and saves their passwords in `%LOCALAPPDATA%\Datastream\PublishingPortal\test-account-passwords.txt`. Existing accounts keep their passwords. The launcher defaults to the Slipstream checkout at `D:\Tool\gemini` and the `Context Ledger` checkout beside Datastream. Use `--slipstream` or `--context-ledger` with the appropriate checkout path to override either location.

Running `Launch-Datastream.cmd` again after startup stops the previous launcher-owned services for the same data folder, waits for their ports to release, and starts fresh processes from the checkout you launched. The Hub opens once the new stack is ready. Extra clicks during startup or restart are ignored. Closing the browser leaves services available. Run `Launch-Datastream.cmd --stop` to shut down launcher-owned services or cancel a pending restart. Existing local data and test accounts are preserved. A healthy standalone Slipstream API can be reused and stays under its original owner's control. An occupied port that the launcher cannot use is reported in a Windows message with the private logs folder.

Codex owns the launcher, process handling, and engineering verification. The user owns desktop and browser acceptance after the Windows entrypoint, readiness checks, and cleanup have been exercised. The existing Python command remains available for console-based development and Hub-only work.
