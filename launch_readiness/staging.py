"""Serve an isolated Datastream tenant on two loopback origins."""

import argparse
from contextlib import ExitStack, closing
from hmac import compare_digest
import json
import os
from pathlib import Path
import sqlite3
import sys
from threading import Thread
import time

from flask import Flask, g, jsonify, request, send_from_directory, session
import pandas as pd
from werkzeug.exceptions import NotFound
from werkzeug.serving import make_server

from backend.datastream_accounts import private_path, upgrade_test_accounts, verify_test_account
from backend.datastream_local import port_number
from backend.datastream_admin import ready as health_response
from backend.db import backend_db
from backend.publishing_portal import authenticate, create_pilot_app
from backend.routes.export import export_data
from backend.services import saved_datasets, workflow_run_repository, workspace_context
from launch_readiness.build import HUB, PORTAL, PORTS
from launch_readiness.storage import ACCOUNTS, exclusive, tenant_accounts


PUBLISHING = "/api/publishing/v1"
DEVSTREAM_ROUTES = {
    "upload_bp", "raw_data_bp", "analysis_bp", "analytics", "cleaning_bp", "manual_cleaning_bp",
    "datahub_bp", "data_workspaces_bp", "source_relationships_bp", "export_bp", "devstream_reports",
}


def configure_storage(root):
    # These modules have process-level state. Never switch tenants in a running service.
    backend_db.DB_PATH = str(root / "catalog.db")
    backend_db._SCHEMA_READY = False
    workspace_context.MANAGED_UPLOAD_ROOT = root / "managed"
    workflow_run_repository.RUN_STORAGE_DIR = root / "workflow_runs"
    with closing(backend_db.get_db_connection()):
        pass


def saved_export(dataset_id):
    try:
        opened = saved_datasets.open_dataset(dataset_id)
    except saved_datasets.SavedDatasetError as exc:
        return jsonify(code=exc.code, error=str(exc)), exc.status
    # Preserve the schema order even for empty results and sorted JSON keys.
    frame = pd.DataFrame(opened["full_data"], columns=[field["name"] for field in opened["schema"]])
    return export_data(frame, opened["source"]["governance_policy"])


def restrict_devstream(app, settings_file, accounts):
    @app.before_request
    def publisher_only():
        if request.endpoint == "devstream_ready":
            return None
        if request.blueprint not in DEVSTREAM_ROUTES or request.endpoint == "datahub_bp.register_dataset":
            return jsonify(code="unavailable_in_staging"), 404
        bearer = "Authorization" in request.headers
        if bearer:
            principal = authenticate(request, settings_file)
        else:
            principal = verify_test_account(settings_file, accounts, session.get("username", ""),
                                            session.get("credential_proof", ""))
            if principal and (session.get("expires_at", 0) <= time.time() or session.get("tenant") != principal.tenant_id or
                              session.get("version") != principal.session_version):
                principal = None
        if principal is None:
            return jsonify(code="authentication_required"), 401
        if principal.tenant_id != accounts.tenant_id or not getattr(principal, "can_open_devstream", False):
            return jsonify(code="publish_forbidden"), 403
        g.actor = principal.actor_id
        if not bearer and request.method not in {"GET", "HEAD", "OPTIONS"}:
            # Ordinary Hub forms send Origin. Publishing also enforces its own CSRF token.
            token = request.headers.get("X-Datastream-CSRF", "")
            if (request.origin != f"http://{request.host}"
                    and not (token and token.isascii() and compare_digest(token, session.get("csrf_token", "")))):
                return jsonify(code="csrf_required"), 403
        if request.endpoint == "export_bp.export_cleaned_data" and "dataset_id" in request.args:
            return saved_export(request.args["dataset_id"])

    @app.after_request
    def private_response(response):
        response.headers["Cache-Control"] = "private, no-store"
        return response


def applications(root, hub_port, portal_port):
    settings_file = root / ACCOUNTS
    tenant_accounts(root, initialize=True)
    upgrade_test_accounts(settings_file)
    accounts = tenant_accounts(root)
    configure_storage(root)
    # Legacy provider modules require nonempty values at import. Their routes are disabled.
    os.environ.update(OPENAI_API_KEY="disabled", GEMINI_API_KEY="disabled", PYTHON_DOTENV_DISABLED="1",
                      ENABLE_DECISION_INTELLIGENCE_COMPATIBILITY="0",
                      DATASTREAM_ACCOUNT_SETTINGS=str(settings_file),
                      DATASTREAM_REPORT_APPROVALS=str(root / "approvals.db"),
                      DATASTREAM_PUBLISHING_PORT=str(portal_port), DATASTREAM_PORTAL_UI_PORT=str(portal_port))
    from backend.app import create_app

    devstream = create_app({"ML_STUDIO_DATABASE_PATH": root / "ml.db",
                            "ML_STUDIO_ARTIFACT_ROOT": root / "artifacts"})
    publishing = create_pilot_app(settings_file, root / "approvals.db", root / "releases.db")
    for app in (devstream, publishing):
        app.config.update(SESSION_COOKIE_NAME=f"datastream_staging_{hub_port}", SESSION_COOKIE_PATH="/api")
    restrict_devstream(devstream, settings_file, accounts)

    publishing.config["MONITOR_PORTS"].update(hub=hub_port, devstream=hub_port, publishing=portal_port)

    @publishing.before_request
    def check_binding():
        if request.endpoint == "publishing_ready":
            try:
                tenant_accounts(root)
            except (OSError, ValueError):
                return health_response("publishing", False)

    return devstream, publishing


def site(name, port, directory, publishing, devstream=None):
    web = Flask(__name__, static_folder=None)

    @web.get("/ready")
    def ready():
        return health_response(name, (directory / "index.html").is_file())

    @web.get("/", defaults={"path": "index.html"})
    @web.get("/<path:path>")
    def static_file(path):
        if path.startswith("publications/"):
            path = "index.html"
        return send_from_directory(directory, path)

    def dispatch(environ, start_response):
        path = environ["PATH_INFO"]
        host = environ.get("HTTP_HOST")
        target = web
        if host not in {f"localhost:{port}", f"127.0.0.1:{port}"}:
            target = NotFound()
        elif path.startswith(PUBLISHING + "/devstream-reports/"):
            target = devstream or NotFound()
        elif path.startswith(PUBLISHING + "/"):
            target = publishing
        elif path.startswith("/api/"):
            target = devstream or NotFound()
        return target(environ, start_response)

    return dispatch


def serve(root, stop_on_eof):
    if (root / ".backup").exists():
        raise ValueError("Restore this backup into a fresh directory before starting staging.")
    if not (root / ACCOUNTS).is_file():
        raise ValueError(f"Missing {ACCOUNTS} in --data. Run init-test-accounts first.")
    if not all(item.is_file() for item in (PORTS, HUB / "build/index.html", PORTAL / "dist/index.html")):
        raise ValueError("Missing staging builds. Run python -m launch_readiness.build first.")
    ports = json.loads(PORTS.read_text(encoding="utf-8"))
    hub, portal = (port_number(ports[name]) for name in ("hub", "portal"))
    devstream, publishing = applications(root, hub, portal)
    with ExitStack() as stack:
        for port, app in (
            (portal, site("portal", portal, PORTAL / "dist", publishing)),
            (hub, site("hub", hub, HUB / "build", publishing, devstream)),
        ):
            server = stack.enter_context(make_server("127.0.0.1", port, app, threaded=True))
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            stack.callback(worker.join)
            stack.callback(server.shutdown)
        print(f"Hub http://localhost:{hub}/  Portal http://localhost:{portal}/", flush=True)
        try:
            if stop_on_eof:
                sys.stdin.read()
            else:
                while True:
                    time.sleep(1)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path, help="absolute private staging directory")
    parser.add_argument("--stop-on-eof", action="store_true", help="stop when the calling process closes stdin")
    args = parser.parse_args()
    try:
        root = private_path(args.data)
        if not root.is_dir():
            parser.error("Create a private --data directory and run init-test-accounts first.")
        with exclusive(root):
            serve(root, args.stop_on_eof)
    except (ValueError, OSError, sqlite3.Error) as exc:
        parser.exit(2, f"Staging startup failed: {exc}\n")
