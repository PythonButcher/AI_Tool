"""Local, operator-provisioned publishing from governed Devstream Data Hub data."""

import argparse
from contextlib import closing
import csv
from decimal import Decimal
from hashlib import sha256
from hmac import compare_digest, digest as hmac_digest
from io import StringIO
import json
from pathlib import Path
import re
from secrets import token_urlsafe
import sqlite3
from time import time
from typing import Annotated, Any, Literal
from uuid import uuid4

from flask import Flask, Request, jsonify, request
import pandas as pd
from pydantic import Field, StringConstraints, TypeAdapter, ValidationError

from backend.analytics.query import AnalyticsError, execute_query, source_bundle
from backend.datastream_accounts import (
    PilotSettings, configure_test_accounts, local_roles, private_path, provision_test_accounts, read_settings,
    reset_admin_password,
)
from backend.db.backend_db import get_db_connection
from backend.datastream_admin import observe, ready, register_admin
from backend.repositories.saved_dataset_repository import get_saved_dataset
from backend.services.saved_datasets import open_dataset
from publishing_portal.backend.api import PortalRequest, create_app
from publishing_portal.backend.snapshots import (
    ApprovedTable, Column, Fingerprint, Id, Label, PortalError, Principal,
    StrictModel, TableSnapshot, encode_manifest,
)


TOKEN = re.compile(r"[A-Za-z0-9_-]{43}", re.ASCII)
DATASET_ID = TypeAdapter(Id)


class ApprovalError(ValueError):
    pass


class ProjectedColumn(Column):
    field: Annotated[str, StringConstraints(min_length=1, max_length=256)]


class DevstreamSelection(StrictModel):
    source: Literal["devstream"] = "devstream"
    dataset_id: Id
    title: Label
    scope_label: Label
    as_of: Annotated[str, StringConstraints(max_length=10)]
    columns: Annotated[list[ProjectedColumn], Field(min_length=1, max_length=100)]
    filters: list[Any] | dict[str, Any] = Field(default_factory=list)


class ApprovalSpec(DevstreamSelection):
    tenant_id: Id
    publisher_actor_id: Id


class SlipstreamSelection(StrictModel):
    source: Literal["slipstream_export"]
    title: Label
    scope_label: Label
    as_of: Annotated[str, StringConstraints(max_length=10)]
    csv: Annotated[str, StringConstraints(min_length=1, max_length=4 * 1024 * 1024)]


class SelectionRequest(StrictModel):
    selection: Annotated[DevstreamSelection | SlipstreamSelection, Field(discriminator="source")]


class SelectionApproval(SelectionRequest):
    reviewed_sha256: Fingerprint


class PublishingRequest(PortalRequest):
    @property
    def max_content_length(self) -> int | None:
        if self.endpoint in {"preview_selection", "approve_selection"}:
            return 5 * 1024 * 1024
        return super().max_content_length


def authenticate(request: Request, settings_file: Path) -> Principal | None:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not TOKEN.fullmatch(token):
        return None
    digest = sha256(token.encode("ascii")).hexdigest()
    settings = read_settings(settings_file)
    for entry in settings.credentials:
        if not entry.enabled:
            continue
        if settings.test_accounts and entry.tenant_id == settings.test_accounts.tenant_id and entry.actor_id in local_roles(settings.test_accounts):
            continue
        if compare_digest(digest, entry.token_sha256):
            return entry.principal()
    return None


def projected_value(row: dict, column: ProjectedColumn):
    value = row[column.field]
    if column.type == "decimal" and type(value) in (int, float, Decimal):
        return format(Decimal(str(value)), "f")
    # Analytics serializes date-typed pandas cells as ISO timestamps.
    if column.type == "date" and isinstance(value, str):
        day, separator, clock = value.partition("T")
        if separator and clock in {"00:00:00", "00:00:00+00:00"}:
            return day
    return value


def _may_read_datahub(settings: PilotSettings, tenant_id: str, actor_id: str, dataset_id: str) -> bool:
    assigned_tenant = settings.datahub_tenants.get(dataset_id)
    if assigned_tenant is not None:
        return assigned_tenant == tenant_id
    accounts = settings.test_accounts
    return bool(accounts and accounts.tenant_id == tenant_id and actor_id in local_roles(accounts) - {"user"})


def _authorized_dataset(settings: PilotSettings, tenant_id: str, actor_id: str, dataset_id: str) -> dict | None:
    with closing(get_db_connection()) as db:
        named = get_saved_dataset(db, dataset_id)
    source_ids = named["definition"]["scope"]["source_ids"] if named else [dataset_id]
    # A grant on a named dataset never bypasses any source's tenant boundary.
    guarded_ids = set(source_ids) | {dataset_id}
    if not all(_may_read_datahub(settings, tenant_id, actor_id, value) for value in guarded_ids):
        raise ApprovalError("Assign the Data Hub dataset and its sources to the publisher's tenant before approval.")
    return named


def _analytics_source(dataset_id: str, named: dict | None) -> dict:
    if named is None:
        return {"kind": "datahub", "id": dataset_id}
    opened = open_dataset(dataset_id, limit=1, expected_revision=named["revision"], include_full=False)
    return {"kind": "workspace", "analysis_context": opened["analysis_context"]}


def _projection_type(dtype) -> str:
    if pd.api.types.is_bool_dtype(dtype):
        return "boolean"
    if pd.api.types.is_integer_dtype(dtype):
        return "integer"
    if pd.api.types.is_float_dtype(dtype):
        return "decimal"
    return "text"


def preview(spec: ApprovalSpec, settings: PilotSettings) -> TableSnapshot:
    named = _authorized_dataset(settings, spec.tenant_id, spec.publisher_actor_id, spec.dataset_id)
    if not any(
        credential.tenant_id == spec.tenant_id
        and credential.actor_id == spec.publisher_actor_id
        and credential.enabled and credential.can_publish
        for credential in settings.credentials
    ):
        raise ApprovalError("The approval requires a configured publisher in the dataset's tenant.")
    fields = [column.field for column in spec.columns]
    result = execute_query({
        "source": _analytics_source(spec.dataset_id, named),
        "query": {"mode": "rows", "columns": fields, "filters": spec.filters, "limit": 10_000},
    })
    if result["truncated"]:
        raise ApprovalError("Narrow the approved scope to at most 10,000 matching rows.")
    try:
        return TableSnapshot.model_validate({
            "schema_version": 1,
            "asset_type": "table",
            "delivery_mode": "snapshot",
            "title": spec.title,
            "as_of": spec.as_of,
            "scope_label": spec.scope_label,
            "source": {"kind": "datahub", "id": spec.dataset_id, "fingerprint": result["dataset"]["fingerprint"]},
            "columns": [column.model_dump(exclude={"field"}) for column in spec.columns],
            "rows": [[projected_value(row, column) for column in spec.columns] for row in result["rows"]],
        })
    except ValidationError as exc:
        raise ApprovalError("The selected projection does not match the snapshot schema or approved column types.") from exc


def preview_slipstream(selection: SlipstreamSelection) -> TableSnapshot:
    content = selection.csv.removeprefix("\ufeff")
    if "\0" in content:
        raise ApprovalError("The CSV export contains an invalid character.")
    fingerprint = sha256(content.encode("utf-8")).hexdigest()
    try:
        records = csv.reader(StringIO(content, newline=""), strict=True)
        headers = next(records, [])
        if not 1 <= len(headers) <= 100 or len({label.strip() for label in headers}) != len(headers):
            raise ApprovalError("Use 1 to 100 uniquely named CSV columns.")
        rows = []
        for row in records:
            if len(row) != len(headers) or len(rows) == 10_000:
                raise ApprovalError("Use a rectangular CSV export with at most 10,000 data rows.")
            rows.append(row)
        return TableSnapshot(
            schema_version=1, asset_type="table", delivery_mode="snapshot",
            title=selection.title, scope_label=selection.scope_label, as_of=selection.as_of,
            source={"kind": "slipstream_export", "id": fingerprint, "fingerprint": fingerprint},
            columns=[Column(id=f"column-{index}", label=label, type="text") for index, label in enumerate(headers, 1)],
            rows=rows,
        )
    except (csv.Error, ValidationError) as exc:
        raise ApprovalError("Use a valid CSV export with supported headers, values and report date.") from exc


def reviewed_digest(spec: StrictModel, manifest: bytes) -> str:
    # Bind the operator's decision to the whole request, including publisher,
    # tenant, projection and structured filters, as well as the rendered table.
    if isinstance(spec, ApprovalSpec):
        # Keep the operator CLI review hash compatible with existing previews.
        fields = ("tenant_id", "publisher_actor_id", "dataset_id", "title", "scope_label", "as_of", "columns", "filters")
        command = spec.model_dump(mode="json")
        review_json = json.dumps({field: command[field] for field in fields}, ensure_ascii=False, separators=(",", ":"))
    else:
        review_json = spec.model_dump_json()
    scoped = review_json.encode("utf-8") + b"\0" + manifest
    return sha256(scoped).hexdigest()


class ApprovalStore:
    def __init__(self, path: Path):
        self.path = path
        with closing(sqlite3.connect(path)) as connection, connection:
            connection.execute("""
                CREATE TABLE IF NOT EXISTS approved_tables (
                    id TEXT PRIMARY KEY,
                    tenant_id TEXT NOT NULL,
                    publisher_actor_id TEXT NOT NULL,
                    manifest BLOB NOT NULL,
                    reviewed_sha256 TEXT NOT NULL
                )
            """)
            connection.execute("""
                CREATE TABLE IF NOT EXISTS report_approval_expiry (
                    id TEXT PRIMARY KEY,
                    expires_at REAL NOT NULL
                )
            """)

    def approve(self, spec: ApprovalSpec, settings: PilotSettings, reviewed_sha256: str) -> str:
        manifest = encode_manifest(preview(spec, settings))
        digest = reviewed_digest(spec, manifest)
        if not compare_digest(digest, reviewed_sha256):
            raise ApprovalError("The table or approval scope changed. Review a fresh preview.")
        return self.save(spec.tenant_id, spec.publisher_actor_id, manifest, digest)

    def save(self, tenant_id: str, publisher_actor_id: str, manifest: bytes, digest: str,
             *, expires_at: float | None = None) -> str:
        approval_id = uuid4().hex
        with closing(sqlite3.connect(self.path)) as connection, connection:
            if expires_at is not None:
                now = time()
                connection.execute("DELETE FROM approved_tables WHERE id IN "
                                   "(SELECT id FROM report_approval_expiry WHERE expires_at <= ?)", (now,))
                connection.execute("DELETE FROM report_approval_expiry WHERE expires_at <= ?", (now,))
                connection.execute("INSERT INTO report_approval_expiry VALUES (?, ?)", (approval_id, expires_at))
            connection.execute(
                "INSERT INTO approved_tables VALUES (?, ?, ?, ?, ?)",
                (approval_id, tenant_id, publisher_actor_id, manifest, digest),
            )
        return approval_id

    def discard_report(self, approval_id: str) -> None:
        with closing(sqlite3.connect(self.path)) as connection, connection:
            deleted = connection.execute("DELETE FROM report_approval_expiry WHERE id = ?", (approval_id,))
            if deleted.rowcount:
                connection.execute("DELETE FROM approved_tables WHERE id = ?", (approval_id,))

    def load(self, principal: Principal, approval_id: str) -> ApprovedTable | None:
        with closing(sqlite3.connect(self.path)) as connection:
            row = connection.execute(
                "SELECT manifest FROM approved_tables AS approval "
                "LEFT JOIN report_approval_expiry AS expiry ON expiry.id = approval.id "
                "WHERE approval.id = ? AND tenant_id = ? AND publisher_actor_id = ? "
                "AND (expiry.expires_at IS NULL OR expiry.expires_at > ?)",
                (approval_id, principal.tenant_id, principal.actor_id, time()),
            ).fetchone()
        if row is None:
            return None
        return ApprovedTable(
            approval_id=approval_id, tenant_id=principal.tenant_id, publisher_actor_id=principal.actor_id,
            manifest=TableSnapshot.model_validate_json(row[0]),
        )


def create_pilot_app(settings_file: Path, approvals_db: Path, releases_db: Path) -> Flask:
    settings_file, approvals_db, releases_db = map(private_path, (settings_file, approvals_db, releases_db))
    if len({settings_file, approvals_db, releases_db}) != 3:
        raise ValueError("Settings, approvals and releases require distinct pilot paths")
    settings = read_settings(settings_file)
    approvals = ApprovalStore(approvals_db)

    def load(principal: Principal, approval_id: str) -> dict | None:
        approval = approvals.load(principal, approval_id)
        if approval is None:
            return None
        source = approval.manifest.source
        if source.kind == "datahub":
            try:
                _authorized_dataset(read_settings(settings_file), principal.tenant_id, principal.actor_id, source.id)
            except ApprovalError:
                return None
        return approval.model_dump()

    def resolve_identity(request: Request) -> Principal | None:
        if "Authorization" in request.headers or browser_identity is None:
            return authenticate(request, settings_file)
        return browser_identity(request)

    app = create_app(
        database_path=releases_db,
        resolve_identity=resolve_identity,
        load_approved_table=load,
        report_review_key=settings.test_accounts.session_secret.encode("ascii") if settings.test_accounts else None,
        local_report_tenant=settings.test_accounts.tenant_id if settings.test_accounts else None,
    )
    app.request_class = PublishingRequest
    review_key = (settings.test_accounts.session_secret if settings.test_accounts else token_urlsafe(32)).encode("ascii")
    browser_identity = None
    if settings.test_accounts:
        browser_identity = configure_test_accounts(app, settings_file, settings.test_accounts)
        observe(app, "publishing", settings_file, settings.test_accounts)
        register_admin(app, settings_file, settings.test_accounts, resolve_identity,
                       app.config.setdefault("MONITOR_PORTS", {}))

    @app.get("/api/publishing/v1/ready")
    def publishing_ready():
        try:
            read_settings(settings_file)
            for path, table in ((approvals_db, "approved_tables"), (releases_db, "publications")):
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                    db.execute(f"SELECT 1 FROM {table} LIMIT 1")
        except (sqlite3.Error, ValueError, OSError):
            return ready("publishing", False)
        return ready("publishing")

    def publisher() -> Principal:
        principal = resolve_identity(request)
        if principal is None:
            raise PortalError(401, "authentication_required", "A verified identity is required.")
        if not principal.can_publish:
            raise PortalError(403, "publish_forbidden", "Publishing permission is required.")
        return principal

    @app.get("/api/publishing/v1/selections/devstream/<dataset_id>")
    def devstream_fields(dataset_id: str):
        principal = publisher()
        try:
            dataset_id = DATASET_ID.validate_python(dataset_id)
            named = _authorized_dataset(read_settings(settings_file), principal.tenant_id, principal.actor_id, dataset_id)
            bundle = source_bundle({"source": _analytics_source(dataset_id, named)})
        except (ValueError, OSError) as exc:
            raise PortalError(404, "selection_unavailable", "The selected dataset is unavailable.") from exc
        fields = [
            {"name": name, "type": _projection_type(dtype)}
            for name, dtype in bundle["dataframe"].dtypes.items()
            if isinstance(name, str) and name and len(name) <= 160 and name.strip()
        ]
        title = named["name"] if named else bundle["dataset_ref"]["dataset_name"]
        return jsonify(title=title, fields=fields)

    def prepare_selection(model: type[SelectionRequest]):
        principal = publisher()
        try:
            command = model.model_validate(request.get_json(silent=True))
            selection = command.selection
            if isinstance(selection, DevstreamSelection):
                spec = ApprovalSpec(
                    **selection.model_dump(), tenant_id=principal.tenant_id, publisher_actor_id=principal.actor_id,
                )
                snapshot = preview(spec, read_settings(settings_file))
            else:
                snapshot = preview_slipstream(selection)
            encoded = encode_manifest(snapshot)
        except ValidationError as exc:
            raise PortalError(400, "invalid_selection", "Provide a valid table selection.") from exc
        except (ApprovalError, AnalyticsError) as exc:
            raise PortalError(422, "selection_unavailable", "The selected output could not be prepared.") from exc
        # A confirmation can only approve the same selection and bytes under the same identity.
        scoped_bytes = principal.model_dump_json().encode("utf-8") + b"\0" + encoded
        review_digest = reviewed_digest(selection, scoped_bytes)
        confirmation = hmac_digest(review_key, bytes.fromhex(review_digest), "sha256").hex()
        return principal, command, snapshot, encoded, confirmation

    @app.post("/api/publishing/v1/selections/preview")
    def preview_selection():
        _, _, snapshot, _, digest = prepare_selection(SelectionRequest)
        return jsonify(manifest=snapshot.model_dump(), reviewed_sha256=digest)

    @app.post("/api/publishing/v1/selections/approve")
    def approve_selection():
        principal, command, _, encoded, digest = prepare_selection(SelectionApproval)
        if not compare_digest(digest, command.reviewed_sha256):
            raise PortalError(409, "selection_changed", "The selection changed. Review a fresh preview.")
        approval_id = approvals.save(principal.tenant_id, principal.actor_id, encoded, digest)
        return jsonify(approval_id=approval_id), 201

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--settings", required=True, type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init-test-accounts")
    commands.add_parser("reset-admin-password", help="offline recovery for an existing active administrator")
    preview_parser = commands.add_parser("preview")
    preview_parser.add_argument("spec", type=Path)
    approve_parser = commands.add_parser("approve")
    approve_parser.add_argument("spec", type=Path)
    approve_parser.add_argument("--approvals", required=True, type=Path)
    approve_parser.add_argument("--reviewed-sha256", required=True)
    serve_parser = commands.add_parser("serve")
    serve_parser.add_argument("--approvals", required=True, type=Path)
    serve_parser.add_argument("--releases", required=True, type=Path)
    serve_parser.add_argument("--port", type=int, default=5175)
    args = parser.parse_args()
    try:
        settings_file = private_path(args.settings)
        if args.command == "reset-admin-password":
            reset_admin_password(settings_file)
            print("Read the new credential privately in the adjacent .admin-reset.txt file.")
            return
        if args.command == "init-test-accounts":
            for username, password in provision_test_accounts(settings_file).items():
                print(f"{username}: {password}")
            return
        if args.command == "serve":
            app = create_pilot_app(settings_file, args.approvals, args.releases)
            app.run(host="127.0.0.1", port=args.port, debug=False, use_reloader=False)
            return

        spec_file = private_path(args.spec)
        settings = read_settings(settings_file)
        spec = ApprovalSpec.model_validate_json(spec_file.read_bytes())
        if args.command == "preview":
            manifest = encode_manifest(preview(spec, settings))
            print(manifest.decode("utf-8"))
            print(f"Reviewed SHA-256: {reviewed_digest(spec, manifest)}")
            return
        approvals_db = private_path(args.approvals)
        if approvals_db in (settings_file, spec_file):
            raise ApprovalError("Approval storage must use a separate path.")
        if not re.fullmatch(r"[a-f0-9]{64}", args.reviewed_sha256):
            raise ApprovalError("Provide the SHA-256 from the reviewed preview.")
        print(ApprovalStore(approvals_db).approve(spec, settings, args.reviewed_sha256))
    except (ApprovalError, PortalError, AnalyticsError) as exc:
        parser.exit(1, f"Publishing pilot: {exc}\n")
    except (OSError, ValueError, sqlite3.Error):
        parser.exit(1, "Publishing pilot: invalid inputs or unavailable private storage.\n")


if __name__ == "__main__":
    main()
