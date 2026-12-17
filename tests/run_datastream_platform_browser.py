"""Run the Windows browser smoke test for the local platform with disposable data."""

import argparse
from base64 import b64encode
from contextlib import ExitStack
from datetime import date
from io import BytesIO
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[1]


def make_report_files() -> dict[str, tuple[str, bytes]]:
    """Create the same report files for the contract and browser smoke tests."""
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Ledger"
    sheet.append(["Account", "Amount", "As of", "Computed"])
    sheet.append(["00019", 12.50, date(2026, 11, 30), "=B2*2"])
    sheet.append(["00020", 2, date(2026, 11, 29), None])
    workbook.create_sheet("Reference").append(["Currency", "USD"])
    stream = BytesIO()
    workbook.save(stream)
    definition = """<?xml version="1.0" encoding="utf-8"?>
<Report xmlns="http://schemas.microsoft.com/sqlserver/reporting/2016/01/reportdefinition">
  <ReportSections>
    <ReportSection>
      <Body><Height>1in</Height></Body><Width>6in</Width><Page />
    </ReportSection>
  </ReportSections>
  <ReportParameters>
    <ReportParameter Name="Period"><DataType>DateTime</DataType></ReportParameter>
  </ReportParameters>
</Report>""".encode()
    return {"excel": ("Ledger.xlsx", stream.getvalue()), "rdl": ("Ledger.rdl", definition)}


def seed(workspace: Path) -> None:
    from flask import Flask

    from backend.routes.datahub_routes import datahub_bp
    from backend.routes.upload import upload_bp
    from backend.services import workspace_context

    (workspace / "backend/db").mkdir(parents=True)
    workspace_context.MANAGED_UPLOAD_ROOT = workspace / "managed"
    app = Flask(__name__)
    app.register_blueprint(upload_bp)
    app.register_blueprint(datahub_bp)
    with app.test_client() as client:
        source = BytesIO(b"Account,Amount,Status\nA-47,125.75,approved\nA-48,99.0,private\n")
        upload = client.post("/api/upload", data={"file": (source, "sales.csv")})
        if upload.status_code != 200:
            raise RuntimeError(f"Devstream smoke-test upload failed ({upload.status_code}).")
        opened = upload.json["workspace"]
        save = client.post("/api/datahub/saved-datasets", json={
            "request_id": "browser-smoke", "name": "Browser test sales", "kind": "source",
            "workspace_id": opened["workspace_id"], "workspace_version": opened["version"],
            "source_id": opened["primary_source_id"],
        })
        if save.status_code != 201:
            raise RuntimeError(f"Devstream smoke-test save failed ({save.status_code}).")


def serve(workspace: Path, slipstream: Path, ports: list[int], hub_only: bool) -> None:
    from backend.datastream_local import DEFAULT_CONTEXT_LEDGER, DEFAULT_PORTS, launch

    signal.signal(signal.SIGBREAK, signal.default_int_handler)
    names = (f"{name}_port" for name in DEFAULT_PORTS)
    options = SimpleNamespace(**dict(zip(names, ports, strict=True)), slipstream=slipstream, skip_slipstream=False,
                              context_ledger=DEFAULT_CONTEXT_LEDGER, hub_only=hub_only)
    cli = [sys.executable, "-m", "backend.publishing_portal", "--settings", str(workspace / "test-accounts.json")]
    try:
        launch(options, workspace, cli, workspace=workspace, require_companions=not hub_only)
    except KeyboardInterrupt:
        pass


def exercise(slipstream: Path, hub_only: bool) -> None:
    from backend.datastream_local import DEFAULT_PORTS

    if not hub_only and not (slipstream / "slipstream-app/vite.config.js").is_file():
        raise SystemExit("Pass --slipstream with the connected Slipstream checkout.")
    with TemporaryDirectory(prefix="datastream-platform-") as directory:
        workspace = Path(directory)
        search_paths = [str(ROOT)] + [str(Path(value).resolve()) for value in os.environ.get("PYTHONPATH", "").split(os.pathsep) if value]
        env = {**os.environ, "PYTHONPATH": os.pathsep.join(search_paths),
               "SLIPSTREAM_DATA_DIR": str(workspace / "slipstream"), "SLIPSTREAM_FORMS_STORAGE": "disabled"}
        child = [sys.executable, str(Path(__file__).resolve()), "--slipstream", str(slipstream)]
        if hub_only:
            child.append("--hub-only")
        else:
            subprocess.run([*child, "--child", "seed"], cwd=workspace, env=env, check=True)
        cli = [sys.executable, "-m", "backend.publishing_portal", "--settings", str(workspace / "test-accounts.json")]
        provisioned = subprocess.run([*cli, "init-test-accounts"], cwd=workspace, env=env, capture_output=True, text=True, check=True)
        passwords = dict(line.split(": ", 1) for line in provisioned.stdout.splitlines())

        with ExitStack() as reservations:
            sockets = [reservations.enter_context(socket.socket()) for _ in DEFAULT_PORTS]
            for reserved in sockets:
                reserved.bind(("127.0.0.1", 0))
            ports = [reserved.getsockname()[1] for reserved in sockets]
        with subprocess.Popen([*child, "--child", "serve", *map(str, ports)], cwd=workspace, env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                              creationflags=subprocess.CREATE_NEW_PROCESS_GROUP) as stack:
            try:
                ready = stack.stdout.readline()
                if not ready.startswith("Open "):
                    raise RuntimeError(f"The disposable Datastream stack did not start. {ready.strip()}")
                launched_ports = dict(zip(DEFAULT_PORTS, ports, strict=True))
                urls = {name: launched_ports[name] for name in ("hub", "portal", "slipstream", "context_ledger")}
                config = {name: f"http://localhost:{port}" for name, port in urls.items()}
                if hub_only:
                    for port in ports[1:]:
                        with socket.socket() as probe:
                            if probe.connect_ex(("127.0.0.1", port)) == 0:
                                raise RuntimeError("A companion is listening during the Hub-only browser test.")
                else:
                    config["report_files"] = {
                        kind: {"filename": filename, "base64": b64encode(content).decode("ascii")}
                        for kind, (filename, content) in make_report_files().items()
                    }
                browser = ROOT / "publishing_portal/test" / ("hub-browser.mjs" if hub_only else "platform-browser.mjs")
                subprocess.run(["node", str(browser)], input=json.dumps({**config, "passwords": passwords}),
                               text=True, cwd=ROOT, check=True, timeout=120)
            finally:
                if stack.poll() is None:
                    stack.send_signal(signal.CTRL_BREAK_EVENT)
                    try:
                        stack.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        subprocess.run(["taskkill", "/PID", str(stack.pid), "/T", "/F"], check=False, capture_output=True)


def main() -> None:
    if os.name != "nt":
        raise SystemExit("This test uses the Windows local Datastream launcher.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--slipstream", type=Path, default=Path("D:/Tool/gemini"))
    parser.add_argument("--hub-only", action="store_true")
    parser.add_argument("--child", choices=("seed", "serve"), help=argparse.SUPPRESS)
    parser.add_argument("ports", type=int, nargs="*", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.child == "seed":
        seed(Path.cwd())
    elif args.child == "serve":
        serve(Path.cwd(), args.slipstream, args.ports, args.hub_only)
    else:
        exercise(args.slipstream.resolve(), args.hub_only)


if __name__ == "__main__":
    main()
