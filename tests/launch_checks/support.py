"""Shared fixtures for the launch checks."""

from contextlib import ExitStack, contextmanager
from hashlib import sha256
import json
import os
from secrets import token_urlsafe
from threading import Thread
from unittest.mock import patch
from uuid import uuid4

import requests
from werkzeug.serving import make_server

from backend.datastream_accounts import provision_test_accounts
from backend.db import backend_db
from backend.services import workflow_run_repository, workspace_context
from backend.utils import global_state
from launch_readiness.staging import ACCOUNTS, PUBLISHING, applications, site
from tests.run_datastream_platform_browser import make_report_files


REPORTS = PUBLISHING + "/reports"
DATA = "/api/datahub"


class Client(requests.Session):
    def __init__(self, url, passwords=None, actor=None):
        super().__init__()
        self.trust_env = False
        self.url = url
        if actor == "excluded":
            self.headers["Authorization"] = "Bearer " + passwords[actor]
        elif actor:
            result = self.call("POST", PUBLISHING + "/test-session",
                               headers={"X-Datastream-Test-Login": "1"},
                               json={"username": actor, "password": passwords[actor]})
            self.headers["X-Datastream-CSRF"] = result.json()["csrf_token"]

    def call(self, method, path, status=200, **kwargs):
        response = self.request(method, self.url + path, timeout=30, allow_redirects=False, **kwargs)
        assert response.status_code == status, (method, path, response.status_code, response.text[:500])
        return response

    def upload(self, name, content, **fields):
        return self.call("POST", "/api/upload", files={"file": (name, content)}, data=fields).json()

    def save(self, workspace, name):
        return self.call("POST", DATA + "/saved-datasets", 201, json={
            "name": name, "request_id": uuid4().hex, "kind": "current",
            "workspace_id": workspace["workspace_id"], "workspace_version": workspace["version"],
            "source_id": workspace["primary_source_id"],
        }).json()["dataset"]

    def reopen(self, dataset):
        return self.call("POST", f"{DATA}/datasets/{dataset}/open", json={}).json()


def provision(root, tenant="north"):
    root.mkdir(exist_ok=True)
    path = root / ACCOUNTS
    passwords = provision_test_accounts(path)
    settings = json.loads(path.read_bytes())
    settings["test_accounts"]["tenant_id"] = tenant
    for entry in settings["credentials"]:
        entry["tenant_id"] = tenant
    passwords["excluded"] = token_urlsafe(32)
    settings["credentials"].append({
        "tenant_id": tenant, "actor_id": "excluded", "can_publish": False,
        "token_sha256": sha256(passwords["excluded"].encode()).hexdigest(),
    })
    path.write_text(json.dumps(settings), encoding="utf-8")
    return passwords


@contextmanager
def tenant_api(root, name="north", *, restart=None):
    """Exercise staging API routing without requiring Node or an existing build."""
    passwords = provision(root, name) if restart is None else restart
    with ExitStack() as stack:
        stack.enter_context(patch.dict(os.environ))
        for module, key in ((backend_db, "DB_PATH"), (backend_db, "_SCHEMA_READY"),
                            (workflow_run_repository, "RUN_STORAGE_DIR"),
                            (workspace_context, "MANAGED_UPLOAD_ROOT")):
            stack.enter_context(patch.object(module, key, getattr(module, key)))
        stack.enter_context(patch.dict(vars(global_state)))
        global_state.set_uploaded_df(None)
        hub = stack.enter_context(make_server("127.0.0.1", 0, None, threaded=True))
        portal = stack.enter_context(make_server("127.0.0.1", 0, None, threaded=True))
        api, publishing = applications(root, hub.server_port, portal.server_port)
        for server, dev in ((hub, api), (portal, None)):
            server.app = site("hub" if dev else "portal", server.server_port, root / "no-site", publishing, dev)
            thread = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
            thread.start()
            stack.callback(thread.join)
            stack.callback(server.shutdown)
        yield f"http://127.0.0.1:{hub.server_port}", passwords


def save_model(dev):
    customers = dev.upload("customers.csv", b"id,region\n1,East\n2,West\n3,East\n")
    ws = customers["workspace"]
    orders = dev.upload("orders.csv", b"buyer,cents\n1,1250\n1,1250\n2,875\n3,300\n",
                        workspace_id=ws["workspace_id"], workspace_version=ws["version"], role="lookup")
    path = "/api/data-workspaces/" + ws["workspace_id"]
    edge = dev.call("POST", path + "/relationships", 201, json={
        "left_source_id": ws["primary_source_id"], "right_source_id": orders["source"]["source_id"],
        "field_pairs": [{"left_field": "id", "right_field": "buyer"}],
        "cardinality": "one_to_many", "join_behavior": "left", "filter_direction": "left_to_right",
    }).json()["relationship"]
    link = path + "/relationships/" + edge["relationship_id"]
    checked = dev.call("POST", link + "/validate").json()["relationship"]
    dev.call("PATCH", link, json={"version": checked["version"], "is_confirmed": True, "is_active": True})
    saved = dev.save(dev.call("GET", path).json()["workspace"], "Sales by region")
    assert saved["kind"] == "model"
    return saved["dataset_id"]


def release_report(dev, title, approval=None, previous=None, attachment=None):
    files = {"excel": attachment or make_report_files()["excel"]}
    package = {"title": title, "scope_label": "Synthetic ledger", "as_of": "2026-11-30",
               "source_app": "devstream", "source_id": "ledger",
               "source_revision": sha256(files["excel"][1]).hexdigest()}
    if approval:
        package["snapshot_approval_id"] = approval
    command = {"package": package, "view_actor_ids": ["user"]}
    if previous:
        command.update(publication_id=previous["publication_id"], expected_current_version_id=previous["version_id"])
    review = dev.call("POST", REPORTS + "/review", files=files, data={"command": json.dumps(command)}).json()
    assert review["assets"][0]["sha256"] == package["source_revision"]
    command["review_token"] = review["review_token"]
    receipt = dev.call("POST", REPORTS + "/releases", 201, files=files, data={"command": json.dumps(command)},
                       headers={"Idempotency-Key": uuid4().hex}).json()
    return receipt, files["excel"][1]
