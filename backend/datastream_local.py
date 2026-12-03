"""Start the loopback Datastream apps using one private test account store."""

import argparse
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

from backend.publishing_portal import private_path


ROOT = Path(__file__).resolve().parents[1]
OPENER = build_opener(ProxyHandler({}))
SESSION = "/api/publishing/v1/test-session"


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
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    else:
        process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def launch(options, data: Path, cli: list[str], *, workspace: Path = ROOT) -> None:
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Install Node.js and run npm ci in frontend/frontend and publishing_portal.")
    hub_app = ROOT / "frontend/frontend"
    portal_app = ROOT / "publishing_portal"
    dev_scripts = hub_app / "node_modules/react-scripts/bin/react-scripts.js"
    vite = portal_app / "node_modules/vite/bin/vite.js"
    if not dev_scripts.is_file() or not vite.is_file():
        raise RuntimeError("Run npm ci in frontend/frontend and publishing_portal first.")

    hub = f"http://localhost:{options.hub_port}"
    portal = f"http://localhost:{options.portal_port}"
    publishing = f"http://127.0.0.1:{options.publishing_port}"
    devstream = f"http://127.0.0.1:{options.devstream_port}"
    for port, name in [(options.hub_port, "Hub"), (options.portal_port, "Portal"),
                       (options.publishing_port, "Publishing service"), (options.devstream_port, "Devstream API")]:
        require_free(port, name)

    slip = options.slipstream.resolve()
    slip_vite = slip / "slipstream-app/node_modules/vite/bin/vite.js"
    slip_python = slip / "backend/.venv/Scripts/python.exe"
    use_slipstream = not options.skip_slipstream and (slip / "slipstream-app/vite.config.js").is_file()
    reuse_slip_backend = False
    if use_slipstream:
        if not slip_vite.is_file():
            raise RuntimeError("Run npm ci in Slipstream's slipstream-app folder first.")
        status, body = request_status("http://127.0.0.1:8000/api/health")
        reuse_slip_backend = status == 200 and '"Slipstream"' in body
        if not reuse_slip_backend:
            require_free(8000, "Slipstream API")
            if not slip_python.is_file():
                raise RuntimeError("Set up the environment in Slipstream's backend folder first.")
        require_free(options.slipstream_port, "Slipstream")

    hotload = {
        **os.environ, "BROWSER": "none", "HOST": "127.0.0.1", "PORT": str(options.hub_port),
        "DATASTREAM_PUBLISHING_PORT": str(options.publishing_port),
        "DATASTREAM_DEVSTREAM_PORT": str(options.devstream_port),
        "REACT_APP_API_URL": ".",
        "REACT_APP_DATASTREAM_PORTAL_PORT": str(options.portal_port),
        "REACT_APP_ENABLE_LOCAL_SLIPSTREAM": str(use_slipstream).lower(),
        "REACT_APP_DATASTREAM_SLIPSTREAM_PORT": str(options.slipstream_port),
        "VITE_DATASTREAM_HUB_PORT": str(options.hub_port),
        "VITE_DATASTREAM_PORTAL_PORT": str(options.portal_port),
    }
    logs = data / "logs"
    logs.mkdir(exist_ok=True)

    with ExitStack() as resources:
        processes = []

        def start(name: str, args: list[str], cwd: Path) -> None:
            record = resources.enter_context((logs / f"{name}.log").open("w", encoding="utf-8"))
            process = subprocess.Popen(args, cwd=cwd, env=hotload, stdin=subprocess.DEVNULL,
                                       stdout=record, stderr=subprocess.STDOUT)
            resources.callback(stop, process)
            processes.append((name, process))

        start("publishing", [*cli, "serve", "--port", str(options.publishing_port), "--approvals", str(data / "approvals.db"),
                             "--releases", str(data / "releases.db")], workspace)
        start("devstream", [sys.executable, "-m", "flask", "--app", "backend.app:create_app", "run", "--host", "127.0.0.1",
                            "--port", str(options.devstream_port)], workspace)
        start("portal", [node, str(vite), "--port", str(options.portal_port)], portal_app)
        start("hub", [node, str(dev_scripts), "start"], hub_app)
        if use_slipstream:
            if not reuse_slip_backend:
                start("slipstream-api", [str(slip_python), "scripts/start_backend.py"], slip / "backend")
            start("slipstream", [node, str(slip_vite), "--port", str(options.slipstream_port)], slip / "slipstream-app")

        deadline = time.monotonic() + 180
        ready = {
            "publishing": lambda: signed_out(publishing),
            "devstream": lambda: request_status(devstream + "/")[0] == 200,
            "portal": lambda: signed_out(portal),
            "hub": lambda: signed_out(hub) and request_status(hub + "/")[0] == 200,
        }
        if use_slipstream:
            ready["slipstream-api"] = lambda: request_status("http://127.0.0.1:8000/api/health")[0] == 200
            ready["slipstream"] = lambda: signed_out(f"http://localhost:{options.slipstream_port}")
        while True:
            for name, process in processes:
                if process.poll() is not None:
                    raise RuntimeError(f"{name} stopped. See logs/{name}.log in your private Datastream folder.")
            for name in list(ready):
                if ready[name]():
                    del ready[name]
            if not ready:
                break
            if time.monotonic() >= deadline:
                raise RuntimeError("Could not start: " + ", ".join(ready) + ". Check the private Datastream logs folder.")
            time.sleep(1)
        print(f"Open {hub} in two browser profiles. Sign in from the Hub. Press Ctrl+C here to stop.", flush=True)
        while True:
            time.sleep(2)
            for name, process in processes:
                if process.poll() is not None:
                    raise RuntimeError(f"{name} stopped. Check the private Datastream logs folder.")


def main() -> None:
    if os.name != "nt":
        raise SystemExit("This launcher uses the Windows local setup.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init", action="store_true", help="provision the two accounts in a new private settings file")
    parser.add_argument("--data", type=Path, default=Path(os.environ["LOCALAPPDATA"]) / "Datastream/PublishingPortal")
    parser.add_argument("--skip-slipstream", action="store_true")
    parser.add_argument("--slipstream", type=Path, default=Path("D:/Tool/gemini"))
    for name, port in [("hub", 3000), ("portal", 5174), ("publishing", 5175), ("devstream", 5000), ("slipstream", 5173)]:
        parser.add_argument(f"--{name}-port", type=port_number, default=port)
    options = parser.parse_args()
    try:
        if len({options.hub_port, options.portal_port, options.publishing_port, options.devstream_port, options.slipstream_port}) != 5:
            raise ValueError("Use a different port for each Datastream service.")
        data = private_path(options.data)
        settings = data / "test-accounts.json"
        cli = [sys.executable, "-m", "backend.publishing_portal", "--settings", str(settings)]
        if options.init:
            data.mkdir(parents=True, exist_ok=True)
            if subprocess.run([*cli, "init-test-accounts"], cwd=ROOT, check=False).returncode:
                raise RuntimeError("Could not provision a new account store. If it already exists, start without --init.")
        if not settings.is_file():
            raise RuntimeError("First run: use --init to generate the two passwords and start Datastream.")
        launch(options, data, cli)
    except KeyboardInterrupt:
        print("Datastream stopped.")
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"Datastream: {exc}\n")


if __name__ == "__main__":
    main()
