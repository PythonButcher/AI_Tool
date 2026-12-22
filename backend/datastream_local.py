"""Start the loopback Datastream apps using one private test account store."""

import argparse
from collections.abc import Callable
from contextlib import ExitStack
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
OPENER = build_opener(ProxyHandler({}))
SESSION = "/api/publishing/v1/test-session"
DEFAULT_PORTS = {
    "hub": 3000, "portal": 5174, "publishing": 5175, "devstream": 5000, "slipstream": 5173,
    "context_ledger": 5273, "context_ledger_api": 8273,
}
DEFAULT_SLIPSTREAM = Path("D:/Tool/gemini")
DEFAULT_CONTEXT_LEDGER = ROOT.parent / "Context Ledger"
SLIPSTREAM_HEALTH = "http://127.0.0.1:8000/api/health"
HIDDEN_PROCESS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def default_data_path() -> Path:
    return Path(os.environ["LOCALAPPDATA"]) / "Datastream/PublishingPortal"


def port_number(value: str) -> int:
    port = int(value)
    if not 1024 <= port <= 65535:
        raise argparse.ArgumentTypeError("Use a port between 1024 and 65535.")
    return port


def request_status(url: str) -> tuple[int, str]:
    try:
        with OPENER.open(url, timeout=2) as response:
            return response.status, response.read(2048).decode("utf-8", errors="replace")
    except HTTPError as response:
        with response:
            return response.code, response.read(2048).decode("utf-8", errors="replace")
    except (OSError, URLError):
        return 0, ""


def signed_out(url: str) -> bool:
    status, body = request_status(url + SESSION)
    if status != 401:
        return False
    try:
        return json.loads(body).get("code") == "authentication_required"
    except (ValueError, AttributeError):
        return False


def slipstream_ready() -> bool:
    status, body = request_status(SLIPSTREAM_HEALTH)
    if status != 200:
        return False
    try:
        health = json.loads(body)
        return health.get("app") == "Slipstream" and health.get("status") == "ok"
    except (ValueError, AttributeError):
        return False


def context_ledger_ready(url: str) -> bool:
    status, body = request_status(url + "/api/app/workspaces")
    if status != 401:
        return False
    try:
        return json.loads(body).get("error", {}).get("code") == "authentication_required"
    except (ValueError, AttributeError):
        return False


def require_free(port: int, name: str) -> None:
    for family, address in [(socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")]:
        if family == socket.AF_INET6 and not socket.has_ipv6:
            continue
        with socket.socket(family, socket.SOCK_STREAM) as probe:
            if probe.connect_ex((address, port)) == 0:
                raise RuntimeError(f"{name} needs port {port}. Close the old local server or choose another port.")


def stop(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    if os.name == "nt":
        # Scope cleanup to this launcher's process and the Node/Python children it spawned.
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       creationflags=HIDDEN_PROCESS, check=False)
    else:
        process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def launch(
    options: argparse.Namespace, data: Path, cli: list[str], *, workspace: Path = ROOT,
    require_companions: bool = False, on_ready: Callable[[str], None] | None = None,
    wait_for_stop: Callable[[float], bool] | None = None,
) -> None:
    def wait(seconds: float) -> bool:
        if wait_for_stop is not None:
            return wait_for_stop(seconds)
        time.sleep(seconds)
        return False

    node = shutil.which("node")
    if not node:
        raise RuntimeError("Install Node.js and run npm ci in frontend/frontend and publishing_portal.")
    hub_app = ROOT / "frontend/frontend"
    portal_app = ROOT / "publishing_portal"
    # Run the CRA start script directly. Its command wrapper spawns another Node console process.
    hub_start = hub_app / "node_modules/react-scripts/scripts/start.js"
    vite = portal_app / "node_modules/vite/bin/vite.js"
    if not hub_start.is_file():
        raise RuntimeError("Run npm ci in frontend/frontend first.")

    hub_only = getattr(options, "hub_only", False)
    companion_notes = []

    def companion_available(port: int, name: str, *, dependency: Path | None = None) -> bool:
        if hub_only:
            return False
        try:
            if dependency is not None and not dependency.is_file():
                raise RuntimeError(f"Install the dependencies for {name} to start it.")
            require_free(port, name)
            return True
        except RuntimeError as exc:
            if require_companions:
                raise
            companion_notes.append(str(exc))
            return False

    hub = f"http://localhost:{options.hub_port}"
    portal = f"http://localhost:{options.portal_port}"
    publishing = f"http://127.0.0.1:{options.publishing_port}"
    devstream = f"http://127.0.0.1:{options.devstream_port}"
    require_free(options.hub_port, "Hub")
    run_portal = companion_available(options.portal_port, "Publishing Portal", dependency=vite)
    run_publishing = companion_available(options.publishing_port, "Publishing service")
    run_devstream = companion_available(options.devstream_port, "Devstream API")

    slip = options.slipstream.resolve()
    slip_vite = slip / "slipstream-app/node_modules/vite/bin/vite.js"
    slip_python = slip / "backend/.venv/Scripts/python.exe"
    use_slipstream = not hub_only and not options.skip_slipstream and (slip / "slipstream-app/vite.config.js").is_file()
    if require_companions and not hub_only and not options.skip_slipstream and not use_slipstream:
        raise RuntimeError(f"Slipstream was not found at {slip}. Pass --slipstream with the installed checkout.")
    run_slipstream = use_slipstream and companion_available(options.slipstream_port, "Slipstream", dependency=slip_vite)
    run_slip_backend = False
    reuse_slip_backend = False
    if run_slipstream:
        reuse_slip_backend = slipstream_ready()
        if not reuse_slip_backend:
            run_slip_backend = companion_available(8000, "Slipstream API", dependency=slip_python)

    ledger = options.context_ledger.resolve()
    ledger_frontend = ledger / "frontend"
    ledger_vite = ledger_frontend / "node_modules/vite/bin/vite.js"
    ledger_python = ledger / "backend/.venv/Scripts/python.exe"
    has_ledger = (ledger / "backend/context_ledger/fixture_server.py").is_file()
    if not has_ledger and require_companions and not hub_only:
        raise RuntimeError(f"Context Ledger was not found at {ledger}. Pass --context-ledger with the installed checkout.")
    run_ledger = (
        has_ledger
        and companion_available(options.context_ledger_api_port, "Context Ledger API", dependency=ledger_python)
        and companion_available(options.context_ledger_port, "Context Ledger", dependency=ledger_vite)
    )
    ledger_api = f"http://127.0.0.1:{options.context_ledger_api_port}"
    ledger_url = f"http://127.0.0.1:{options.context_ledger_port}"

    hotload = {
        **os.environ, "BROWSER": "none", "HOST": "127.0.0.1", "PORT": str(options.hub_port), "PYTHONUNBUFFERED": "1",
        "DATASTREAM_PUBLISHING_PORT": str(options.publishing_port),
        "DATASTREAM_HUB_PORT": str(options.hub_port),
        "DATASTREAM_ACCOUNT_SETTINGS": str(data / "test-accounts.json"),
        "DATASTREAM_REPORT_APPROVALS": str(data / "approvals.db"),
        "DATASTREAM_PORTAL_UI_PORT": str(options.portal_port),
        "DATASTREAM_IDENTITY_PYTHON": cli[0],
        "DATASTREAM_DEVSTREAM_PORT": str(options.devstream_port),
        "REACT_APP_API_URL": ".",
        "REACT_APP_DATASTREAM_PORTAL_PORT": str(options.portal_port),
        "REACT_APP_DATASTREAM_SLIPSTREAM_PORT": str(options.slipstream_port),
        "REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT": str(options.context_ledger_port) if run_ledger else "",
        "VITE_DATASTREAM_HUB_PORT": str(options.hub_port),
        "VITE_DATASTREAM_PORTAL_PORT": str(options.portal_port),
    }
    logs = data / "logs"
    logs.mkdir(exist_ok=True)

    with ExitStack() as resources:
        processes = []

        def start(name: str, args: list[str], cwd: Path, *, env: dict[str, str] = hotload) -> None:
            record = resources.enter_context((logs / f"{name}.log").open("w", encoding="utf-8"))
            try:
                process = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                           stdout=record, stderr=subprocess.STDOUT, creationflags=HIDDEN_PROCESS)
            except OSError:
                if name == "hub" or require_companions:
                    raise
                companion_notes.append(f"Could not start {name}. See logs/{name}.log in your private Datastream folder.")
                return
            resources.callback(stop, process)
            processes.append((name, process))

        start("hub", [node, str(hub_start)], hub_app)
        if run_publishing:
            start("publishing", [*cli, "serve", "--port", str(options.publishing_port), "--approvals", str(data / "approvals.db"),
                                 "--releases", str(data / "releases.db")], workspace)
        if run_devstream:
            start("devstream", [cli[0], "-m", "flask", "--app", "backend.app:create_app", "run", "--no-reload", "--host", "127.0.0.1",
                                "--port", str(options.devstream_port)], workspace)
        if run_portal:
            start("portal", [node, str(vite), "--port", str(options.portal_port)], portal_app)
        if run_slip_backend:
            start("slipstream-api", [str(slip_python), "scripts/start_backend.py"], slip / "backend")
        if run_slipstream:
            start("slipstream", [node, str(slip_vite), "--port", str(options.slipstream_port)], slip / "slipstream-app")
        if run_ledger:
            # The shared local demo uses the fixture's in-memory workspace.
            start("context-ledger-api", [str(ledger_python), "-m", "uvicorn", "context_ledger.fixture_server:app",
                                         "--app-dir", "backend", "--host", "127.0.0.1",
                                         "--port", str(options.context_ledger_api_port)], ledger,
                  env=hotload | {"CONTEXT_LEDGER_DATABASE_URL": "", "CONTEXT_LEDGER_FIXTURE_SCENARIO": "ready"})
            start("context-ledger", [node, str(ledger_vite), "--host", "127.0.0.1",
                                     "--port", str(options.context_ledger_port), "--strictPort"], ledger_frontend,
                  env=hotload | {"CONTEXT_LEDGER_API_PROXY_TARGET": ledger_api})

        deadline = time.monotonic() + 180
        def app_ready(url: str) -> bool:
            return signed_out(url) and request_status(url + "/")[0] == 200

        probes = {
            "hub": lambda: app_ready(hub),
            "publishing": lambda: signed_out(publishing),
            "devstream": lambda: request_status(devstream + "/")[0] == 200,
            "portal": lambda: app_ready(portal),
            "slipstream-api": slipstream_ready,
            "slipstream": lambda: app_ready(f"http://localhost:{options.slipstream_port}"),
            "context-ledger-api": lambda: context_ledger_ready(ledger_api),
            "context-ledger": lambda: request_status(ledger_url + "/")[0] == 200 and context_ledger_ready(ledger_url),
        }
        pending = {name: probes[name] for name, _ in processes}
        if reuse_slip_backend:
            pending["slipstream-api"] = probes["slipstream-api"]

        def announce_hub() -> None:
            if on_ready is not None:
                on_ready(hub)
                return
            print(f"Open {hub} in two browser profiles. Sign in from the Hub. Press Ctrl+C here to stop.", flush=True)
            for note in companion_notes:
                print(note, flush=True)
            companion_notes.clear()

        def check_processes() -> None:
            for name, process in processes[:]:
                if process.poll() is None:
                    continue
                message = f"{name} stopped. See logs/{name}.log in your private Datastream folder."
                if name == "hub" or require_companions:
                    raise RuntimeError(message)
                print(message, flush=True)
                pending.pop(name, None)
                processes.remove((name, process))

        announced = False
        while True:
            if wait(0):
                return
            check_processes()
            for name, check in list(pending.items()):
                if check():
                    del pending[name]
            if wait(0):
                return
            if "hub" not in pending and not require_companions and not announced:
                announce_hub()
                announced = True
            if not pending:
                break
            if time.monotonic() >= deadline:
                message = "Could not start " + ", ".join(pending) + ". Check the private Datastream logs folder."
                if "hub" in pending or require_companions:
                    raise RuntimeError(message)
                print(message, flush=True)
                break
            if wait(1):
                return
        check_processes()
        if not announced:
            announce_hub()
        while not wait(2):
            check_processes()


def main() -> None:
    if os.name != "nt":
        raise SystemExit("This launcher uses the Windows local setup.")
    from backend.datastream_accounts import private_path, provision_test_accounts, upgrade_test_accounts

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init", action="store_true", help="provision the test accounts in a new private settings file")
    parser.add_argument("--accounts-only", action="store_true", help="prepare accounts without starting the apps")
    parser.add_argument("--hub-only", action="store_true", help="start the Hub and its sign-in only")
    parser.add_argument("--data", type=Path, default=default_data_path())
    parser.add_argument("--skip-slipstream", action="store_true")
    parser.add_argument("--slipstream", type=Path, default=DEFAULT_SLIPSTREAM)
    parser.add_argument("--context-ledger", type=Path, default=DEFAULT_CONTEXT_LEDGER)
    for name, port in DEFAULT_PORTS.items():
        parser.add_argument(f"--{name.replace('_', '-')}-port", type=port_number, default=port)
    options = parser.parse_args()
    try:
        if len({getattr(options, f"{name}_port") for name in DEFAULT_PORTS}) != len(DEFAULT_PORTS):
            raise ValueError("Use a different port for each Datastream service.")
        data = private_path(options.data)
        settings = data / "test-accounts.json"
        cli = [sys.executable, "-m", "backend.publishing_portal", "--settings", str(settings)]
        if options.init:
            data.mkdir(parents=True, exist_ok=True)
            try:
                passwords = provision_test_accounts(settings)
            except FileExistsError as exc:
                raise RuntimeError("Accounts already exist. Start without --init to keep them.") from exc
            for username, password in passwords.items():
                print(f"{username}: {password}", flush=True)
        if not settings.is_file():
            raise RuntimeError("First run: use --init to generate passwords and start Datastream.")
        upgrade_test_accounts(settings)
        if options.accounts_only:
            return
        launch(options, data, cli)
    except KeyboardInterrupt:
        print("Datastream stopped.")
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"Datastream: {exc}\n")


if __name__ == "__main__":
    main()
