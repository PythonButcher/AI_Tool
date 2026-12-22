"""Local Datastream test identity shared by the Hub and publishing service."""

from hashlib import sha256
from hmac import compare_digest
import json
import os
from pathlib import Path
from secrets import token_urlsafe
import sys
from tempfile import NamedTemporaryFile
from typing import Annotated

from flask import Flask, jsonify
from pydantic import Field, StringConstraints, model_validator

from publishing_portal.backend.snapshots import Fingerprint, Id, PortalError, Principal, StrictModel
from publishing_portal.backend.test_accounts import credential_proof, register_test_accounts


class Credential(Principal):
    token_sha256: Fingerprint
    enabled: bool = True
    session_version: int = 0

    def principal(self) -> Principal:
        return Principal(tenant_id=self.tenant_id, actor_id=self.actor_id, can_publish=self.can_publish)


class TestAccounts(StrictModel):
    tenant_id: Id
    session_secret: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]
    admin_provisioned: bool = False


class LocalPrincipal(Principal):
    can_admin: bool
    can_open_devstream: bool
    session_version: int = Field(exclude=True)


def local_roles(accounts):
    return {"dev", "user", "admin"} if accounts.admin_provisioned else {"dev", "user"}


class PilotSettings(StrictModel):
    schema_version: int
    credentials: Annotated[list[Credential], Field(max_length=1000)]
    datahub_tenants: dict[Id, Id]
    test_accounts: TestAccounts | None = None

    @model_validator(mode="after")
    def check_settings(self):
        digests = {entry.token_sha256 for entry in self.credentials}
        subjects = {(entry.tenant_id, entry.actor_id) for entry in self.credentials}
        if self.schema_version != 1 or len(digests) != len(subjects) or len(digests) != len(self.credentials):
            raise ValueError("Settings require version 1, unique credentials and unique tenant actors")
        return self


def private_path(path: Path) -> Path:
    repository = Path(__file__).resolve().parents[1]
    if not path.is_absolute() or path.resolve().is_relative_to(repository):
        raise ValueError("Use absolute pilot paths outside the repository and web roots")
    return path.resolve()


def read_settings(path: Path) -> PilotSettings:
    return PilotSettings.model_validate_json(path.read_bytes())


def replace_settings(path: Path, data: dict):
    PilotSettings.model_validate(data)
    stream = NamedTemporaryFile(dir=path.parent, delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            stream.write(json.dumps(data, indent=2).encode())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def upgrade_test_accounts(path: Path):
    """Offline, one-way migration. Never infer a new administrator on a marked profile."""
    settings = read_settings(path)
    accounts = settings.test_accounts
    if not accounts or accounts.admin_provisioned:
        return
    names = {c.actor_id for c in settings.credentials if c.tenant_id == accounts.tenant_id}
    if not {"dev", "user"} <= names or "admin" in names:
        return
    data = json.loads(path.read_bytes())
    data["credentials"].append(dict(tenant_id=accounts.tenant_id, actor_id="admin", can_publish=True))
    data["test_accounts"]["admin_provisioned"] = True
    write_admin_password(path, data, data["credentials"][-1], path.with_suffix(".admin.txt"))


def reset_admin_password(path: Path):
    """Explicit offline recovery. A missing or disabled account stays that way."""
    accounts = read_settings(path).test_accounts
    data = json.loads(path.read_bytes())
    if accounts and accounts.admin_provisioned:
        for entry in data["credentials"]:
            if (entry["actor_id"] == "admin" and entry["tenant_id"] == accounts.tenant_id
                    and entry.get("enabled", True)):
                write_admin_password(path, data, entry, path.with_suffix(".admin-reset.txt"))
                return
    raise ValueError("No active administrator to recover")


def write_admin_password(path, data, entry, recovery):
    # Exclusive creation protects a previous recovery copy and serializes concurrent upgrades.
    password = token_urlsafe(32)
    entry["token_sha256"] = sha256(password.encode()).hexdigest()
    with recovery.open("x", encoding="utf-8") as stream:
        stream.write(f"admin: {password}\n")
    try:
        replace_settings(path, data)
    except Exception:
        recovery.unlink()
        raise


def verify_test_account(settings_file: Path, test_accounts: TestAccounts,
                        username: str, proof: str) -> Principal | None:
    current = read_settings(settings_file)
    if current.test_accounts != test_accounts or username not in local_roles(test_accounts):
        return None
    for account in current.credentials:
        if account.tenant_id == test_accounts.tenant_id and account.actor_id == username:
            if account.enabled and compare_digest(proof, credential_proof(test_accounts.session_secret, account.token_sha256)):
                return LocalPrincipal(tenant_id=account.tenant_id, actor_id=username,
                                      can_publish=account.can_publish and username != "user",
                                      can_open_devstream=username != "user", can_admin=username == "admin",
                                      session_version=account.session_version)
    return None


def configure_test_accounts(app: Flask, settings_file: Path, test_accounts: TestAccounts):
    def verify(username: str, proof: str) -> Principal | None:
        return verify_test_account(settings_file, test_accounts, username, proof)

    return register_test_accounts(app, test_accounts.session_secret, verify)


def provision_test_accounts(settings_file: Path) -> dict[str, str]:
    passwords = {username: token_urlsafe(32) for username in ("dev", "user", "admin")}
    tenant_id = "datastream-test"
    settings = PilotSettings(
        schema_version=1,
        credentials=[
            Credential(tenant_id=tenant_id, actor_id=username, can_publish=username != "user",
                       token_sha256=sha256(password.encode("ascii")).hexdigest())
            for username, password in passwords.items()
        ],
        datahub_tenants={},
        test_accounts=TestAccounts(tenant_id=tenant_id, session_secret=token_urlsafe(32), admin_provisioned=True),
    )
    with settings_file.open("x", encoding="utf-8") as stream:
        stream.write(settings.model_dump_json(indent=2))
    return passwords


def hub_request(settings_file: Path, incoming: dict) -> dict:
    """Handle a Hub request over stdin without listening on another port."""
    settings_file = private_path(settings_file)
    try:
        settings = read_settings(settings_file)
    except FileNotFoundError:
        return {"status": 404, "body": {"code": "test_accounts_missing",
                "error": "Set up the local Datastream test accounts first."}}
    if not settings.test_accounts:
        return {"status": 404, "body": {"code": "test_accounts_disabled", "error": "Local test accounts are disabled."}}

    app = Flask(__name__, static_folder=None)
    from backend.datastream_admin import observe, register_admin

    app.config["MAX_CONTENT_LENGTH"] = 1024
    resolve = configure_test_accounts(app, settings_file, settings.test_accounts)
    observe(app, "hub", settings_file, settings.test_accounts)
    register_admin(app, settings_file, settings.test_accounts, resolve, {
        "hub": os.getenv("DATASTREAM_HUB_PORT"), "devstream": os.getenv("DATASTREAM_DEVSTREAM_PORT"),
        "publishing": os.getenv("DATASTREAM_PUBLISHING_PORT"),
    })

    @app.errorhandler(PortalError)
    def session_error(exc):
        return jsonify(code=exc.code, error=str(exc)), exc.status

    # Reuse the same cookie serializer, role resolver and CSRF checks as the companion apps.
    with app.test_client(use_cookies=False) as client:
        response = client.open(
            incoming.get("path", "/api/publishing/v1/test-session"), method=incoming["method"],
            headers=incoming["headers"], data=incoming["body"],
            environ_overrides={"REMOTE_ADDR": "127.0.0.1"},
        )
    return {"status": response.status_code, "body": response.get_json(silent=True),
            "request_id": response.headers.get("X-Request-ID"), "cookies": response.headers.getlist("Set-Cookie")}


if __name__ == "__main__":
    try:
        result = hub_request(Path(sys.argv[1]), json.load(sys.stdin))
    except (KeyError, OSError, ValueError):
        result = {"status": 503, "body": {"code": "test_accounts_unavailable",
                  "error": "The Hub could not read the local Datastream account settings."}}
    print(json.dumps(result))
