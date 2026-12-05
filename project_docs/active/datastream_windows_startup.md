# Datastream Windows startup

## Phase 1 — One-click local startup

Double-click `Launch-Datastream.cmd` from the checkout. The launcher starts the Hub, Devstream API, Publishing service, Portal, and Slipstream frontend and API. These are the services behind the Hub's connected tools. Contextstream needs its own workspace permission integration before the launcher can include it.

The existing Python launcher already knows how to start the services, keep their logs private, check API and sign-in readiness, and stop its children. The Windows entrypoint runs that launcher without service consoles and opens the Hub through the Windows default browser once the complete stack is ready. Tools open when selected from the Hub and keep the existing local accounts and `localhost` URLs.

The launcher uses the installed Python and Node.js runtimes and prepares missing project dependencies automatically. On first launch it creates local test accounts and saves their passwords in `%LOCALAPPDATA%\Datastream\PublishingPortal\test-account-passwords.txt`. Existing accounts keep their passwords. The launcher defaults to the Slipstream checkout at `D:\Tool\gemini` and accepts `--slipstream` for a different installed checkout.

A second click during startup or while the stack runs leaves the current instance alone. Closing the browser leaves services available. Run `Launch-Datastream.cmd --stop` to shut down launcher-owned services. Startup errors surface in a Windows message and name the private logs folder. A healthy standalone Slipstream API can be reused and stays under its original owner's control.

Codex owns the launcher, process handling, and engineering verification. The user owns desktop and browser acceptance after the Windows entrypoint, readiness checks, and cleanup have been exercised. The existing Python command remains available for console-based development and Hub-only work.
