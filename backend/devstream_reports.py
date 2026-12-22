"""Publisher-facing Devstream workflow for private Portal reports."""

from contextlib import closing
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from hashlib import sha256
from hmac import compare_digest
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from threading import BoundedSemaphore, Lock
from time import time
from typing import Annotated, Any, Literal
from uuid import uuid4

from flask import Blueprint, Flask, Request, jsonify, request, session
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.utils.exceptions import IllegalCharacterError
from pydantic import Field, TypeAdapter, ValidationError
import requests
from werkzeug.exceptions import RequestEntityTooLarge

from backend.analytics.query import describe_field, execute_query, source_bundle
from backend.datastream_accounts import configure_test_accounts, private_path, read_settings
from backend.datastream_admin import observe, ready, trace_headers
from backend.db.backend_db import get_db_connection
from backend.publishing_portal import (
    ApprovalStore, ProjectedColumn, _analytics_source, _authorized_dataset, _projection_type, projected_value,
)
from publishing_portal.backend.report_assets import FILE_LIMITS, MEDIA_TYPES, ReportPackage, ReportReview
from publishing_portal.backend.snapshots import (
    Fingerprint, Id, Label, PortalError, ReleaseTarget, StrictModel, TableSnapshot, VersionId, encode_manifest,
)


API = "/api/publishing/v1/devstream-reports"
MIB = 1024 * 1024
COMMAND_LIMIT = 4 * MIB
REVIEW_LIFETIME = 30 * 60
PAGE_SIZE = 100
MAX_REVIEWS = 8
VERSION_ID = TypeAdapter(VersionId)
DATASET_ID = TypeAdapter(Id)
FINGERPRINT = TypeAdapter(Fingerprint)


class DataHubSource(StrictModel):
    kind: Literal["datahub"]
    dataset_id: Id
    filters: list[Any] | dict[str, Any] = Field(default_factory=list)


class AnalyticsSource(StrictModel):
    kind: Literal["analytics"]
    result_fingerprint: Fingerprint
    source: dict[str, Any]
    query: dict[str, Any]
    dataset: list[dict[str, Any]] | None = None
    semantic_model: dict[str, Any] | None = None


class ReportSelection(ReleaseTarget):
    source: Annotated[DataHubSource | AnalyticsSource, Field(discriminator="kind")]
    title: Label
    scope_label: Label
    as_of: str
    view_actor_ids: list[Literal["user"]] = Field(default_factory=lambda: ["user"], min_length=1, max_length=1)
    columns: list[ProjectedColumn] = Field(min_length=1, max_length=100)
    format: Literal["excel", "rdl"]
    include_snapshot: bool = False


class ReleaseConfirmation(StrictModel):
    confirm_snapshot: bool = False


class ProducerRequest(Request):
    @property
    def max_content_length(self):
        if self.endpoint == "devstream_reports.review":
            return COMMAND_LIMIT + FILE_LIMITS["rdl"] + 65536
        if self.endpoint == "devstream_reports.release":
            return 1024
        return super().max_content_length

    @property
    def max_form_memory_size(self):
        if self.endpoint == "devstream_reports.review":
            return COMMAND_LIMIT
        return super().max_form_memory_size


def resolve_selection(selection, settings, principal) -> tuple[TableSnapshot, dict]:
    source = selection.source
    fields = [column.field for column in selection.columns]
    if isinstance(source, DataHubSource):
        dataset_id = source.dataset_id
        named = _authorized_dataset(settings, principal.tenant_id, principal.actor_id, dataset_id)
        executable = _analytics_source(dataset_id, named)
        result = execute_query({"source": executable, "query": {
            "mode": "rows", "columns": fields, "filters": source.filters, "limit": 10_000,
        }})
        if result["truncated"]:
            raise PortalError(422, "selection_too_large", "Narrow the selection to at most 10,000 matching rows.")
        selection_revision = named["revision"] if named else None
        source_kind = "datahub"
    else:
        executable = source.source
        kind = executable.get("kind")
        if kind == "workspace":
            context = executable.get("analysis_context")
            source_ids = context.get("source_ids") if isinstance(context, dict) else None
            if not isinstance(source_ids, list) or not source_ids:
                raise ValueError("Missing workspace sources")
            for source_id in source_ids:
                source_id = DATASET_ID.validate_python(source_id)
                _authorized_dataset(settings, principal.tenant_id, principal.actor_id, source_id)
        elif kind == "datahub":
            source_id = DATASET_ID.validate_python(executable.get("id"))
            # The Analytics route resolves a concrete Data Hub source. Named
            # datasets use the workspace context on the Analytics path.
            if _authorized_dataset(settings, principal.tenant_id, principal.actor_id, source_id) is not None:
                raise ValueError("Use the saved dataset's workspace context")
        elif kind != "inline":
            raise ValueError("Unknown Analytics source kind")
        result = execute_query({"source": executable, "query": source.query,
                                "dataset": source.dataset, "semantic_model": source.semantic_model})
        if not compare_digest(result["result_fingerprint"], source.result_fingerprint):
            raise PortalError(409, "selection_changed", "Analytics has changed. Run and select the result again.")
        selection_revision = None
        dataset_id = sha256(json.dumps(executable, sort_keys=True).encode("utf-8")).hexdigest()
        source_kind = "workspace"

    if len(set(fields)) != len(fields) or not set(fields).issubset(result["columns"]):
        raise ValueError("Select distinct columns from the result")
    projection = [column.model_dump() for column in selection.columns]
    revision = sha256(json.dumps([selection_revision, result["result_fingerprint"], projection],
                                 sort_keys=True).encode()).hexdigest()
    manifest = TableSnapshot(
        schema_version=1, asset_type="table", delivery_mode="snapshot", title=selection.title,
        as_of=selection.as_of, scope_label=selection.scope_label,
        source={"id": dataset_id, "kind": source_kind, "fingerprint": revision},
        columns=[column.model_dump(exclude={"field"}) for column in selection.columns],
        rows=[[projected_value(row, column) for column in selection.columns] for row in result["rows"]],
    )
    return manifest, {
        "kind": source.kind, "source_revision": revision, "saved_revision": selection_revision,
        "result_fingerprint": result["result_fingerprint"], "filters": result["filters"],
        "period": result["period"], "offset": result["offset"], "total_result_rows": result["total_result_rows"],
    }


def workbook_bytes(manifest: TableSnapshot) -> bytes:
    workbook = Workbook(write_only=True, iso_dates=True)
    sheet = workbook.create_sheet("Report")

    def literal(value):
        cell = WriteOnlyCell(sheet, value=value)
        cell.data_type = "s"
        return cell

    def cell_value(value, kind):
        if value is None or kind == "boolean":
            return value
        if kind == "date":
            return date.fromisoformat(value)
        if kind == "text":
            return literal(value)
        numeric = Decimal(value)
        digits = "".join(map(str, numeric.as_tuple().digits)).rstrip("0")
        if len(digits) > 15:
            raise ValueError("Excel precision")
        return numeric

    try:
        # Validate before streaming rows to OpenPyXL's worksheet temporary file.
        if any(ILLEGAL_CHARACTERS_RE.search(column.label) for column in manifest.columns):
            raise ValueError("Excel header")
        for row in manifest.rows:
            for value, column in zip(row, manifest.columns):
                if isinstance(value, str) and ILLEGAL_CHARACTERS_RE.search(value):
                    raise ValueError("Excel text")
                if value is not None and column.type in {"integer", "decimal"}:
                    cell_value(value, column.type)
        sheet.append([literal(column.label) for column in manifest.columns])
        for row in manifest.rows:
            sheet.append([cell_value(value, column.type) for value, column in zip(row, manifest.columns)])
        output = BytesIO()
        workbook.save(output)
    except (IllegalCharacterError, ValueError) as exc:
        raise PortalError(422, "unsupported_workbook_value",
                          "Excel cannot preserve a selected value. Check text characters and numeric precision.") from exc
    if output.tell() > FILE_LIMITS["excel"]:
        raise PortalError(413, "asset_size_invalid", "The generated workbook exceeds 8 MiB.")
    return output.getvalue()


@dataclass
class PreparedReport:
    selection: ReportSelection
    revision: str
    session_token: str
    expires_at: float
    manifest: TableSnapshot
    command: dict
    files: dict
    lock: Lock = field(default_factory=Lock)
    attempted: bool = False
    receipt: dict | None = None


def register_devstream_reports(app: Flask, settings_file: Path, approvals_file: Path, portal_port: int,
                               portal_ui_port: int) -> None:
    settings_file = private_path(settings_file)
    settings = read_settings(settings_file)
    if not settings.test_accounts:
        return
    resolve_identity = configure_test_accounts(app, settings_file, settings.test_accounts)
    observe(app, "devstream", settings_file, settings.test_accounts)

    @app.get("/api/ready")
    def devstream_ready():
        try:
            with closing(get_db_connection()) as db:
                db.execute("SELECT 1 FROM datahub_datasets LIMIT 1")
        except sqlite3.Error:
            return ready("devstream", False)
        return ready("devstream")

    approvals = ApprovalStore(private_path(approvals_file))
    app.request_class = ProducerRequest
    bp = Blueprint("devstream_reports", __name__, url_prefix=API)
    reviews: dict[str, PreparedReport] = {}
    reviews_lock = Lock()
    preparing = BoundedSemaphore(2)

    def publisher():
        principal = resolve_identity(request)
        if principal is None:
            raise PortalError(401, "authentication_required", "Sign in to review and release reports.")
        if not principal.can_publish:
            raise PortalError(403, "publish_forbidden", "Publishing permission is required.")
        return principal

    def portal_post(path, command, files, expected_status, key=None):
        headers = {"X-Datastream-CSRF": session["csrf_token"], **trace_headers(settings.test_accounts)}
        if key is not None:
            headers["Idempotency-Key"] = key
        cookie = app.config["SESSION_COOKIE_NAME"]
        try:
            with requests.Session() as transport:
                transport.trust_env = False
                response = transport.post(
                    f"http://127.0.0.1:{portal_port}/api/publishing/v1/reports/{path}", headers=headers,
                    cookies={cookie: request.cookies[cookie]}, data={"command": json.dumps(command)},
                    files=files, allow_redirects=False, timeout=(3, 30),
                )
            result = response.json()
        except (requests.RequestException, ValueError) as exc:
            raise PortalError(503, "portal_unavailable", "The Publishing Portal did not respond. Retry when it is available.") from exc
        if response.status_code == expected_status and isinstance(result, dict):
            return result
        if 400 <= response.status_code < 500 and isinstance(result, dict) and isinstance(result.get("code"), str):
            raise PortalError(response.status_code, result["code"], result.get("error", "The Portal rejected the request."))
        raise PortalError(503, "portal_unavailable", "The Publishing Portal is unavailable. Retry the same release.")

    def checked_selection(selection, principal):
        try:
            return resolve_selection(selection, read_settings(settings_file), principal)
        except (ValueError, KeyError, TypeError) as exc:
            raise PortalError(422, "selection_unavailable",
                              "Verify source access, filters, projected columns, and column types.") from exc

    def page(manifest, offset):
        rows = manifest.rows[offset:offset + PAGE_SIZE]
        return {"offset": offset, "rows": rows, "row_count": len(manifest.rows),
                "next_offset": offset + len(rows) if offset + len(rows) < len(manifest.rows) else None}

    def lookup(review_id):
        with reviews_lock:
            prepared = reviews.get(review_id)
        if (prepared is None or prepared.expires_at <= time()
                or not compare_digest(prepared.session_token, session["csrf_token"])):
            raise PortalError(404, "review_not_found", "Review the selection again in this session.")
        return prepared

    @bp.after_request
    def no_cache(response):
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @bp.errorhandler(PortalError)
    def portal_error(exc):
        return jsonify(code=exc.code, error=str(exc)), exc.status

    @bp.errorhandler(RequestEntityTooLarge)
    def too_large(_exc):
        return jsonify(code="request_too_large", error="The selection or upload exceeds the supported size."), 413

    @bp.errorhandler(sqlite3.Error)
    @bp.errorhandler(OSError)
    def storage_unavailable(_exc):
        return jsonify(code="storage_unavailable", error="Devstream could not access local publishing storage."), 503

    @bp.get("/datasets/<dataset_id>")
    def dataset_fields(dataset_id):
        principal = publisher()
        try:
            dataset_id = DATASET_ID.validate_python(dataset_id)
            named = _authorized_dataset(read_settings(settings_file), principal.tenant_id, principal.actor_id, dataset_id)
            bundle = source_bundle({"source": _analytics_source(dataset_id, named)})
        except ValueError as exc:
            raise PortalError(404, "selection_unavailable", "The selected dataset is unavailable.") from exc
        fields = [
            {"name": name, "type": "date" if describe_field(series)["type"] == "date" else _projection_type(series.dtype)}
            for name, series in bundle["dataframe"].items() if isinstance(name, str) and 0 < len(name.strip()) <= 160
        ]
        return jsonify(title=named["name"] if named else bundle["dataset_ref"]["dataset_name"], fields=fields)

    @bp.post("/review")
    def review():
        principal = publisher()
        try:
            commands = request.form.getlist("command")
            if request.mimetype != "multipart/form-data" or len(commands) != 1 or set(request.form) != {"command"}:
                raise ValueError("Invalid command field")
            selection = ReportSelection.model_validate_json(commands[0])
            parts = request.files.getlist("rdl")
            if (set(request.files) - {"rdl"} or len(parts) != int(selection.format == "rdl")
                    or (selection.include_snapshot and selection.format != "rdl")):
                raise ValueError("Invalid format selection")
            package = ReportPackage(title=selection.title, scope_label=selection.scope_label, as_of=selection.as_of,
                                    source_app="devstream", source_id="pending", source_revision="0" * 64)
        except ValueError as exc:
            raise PortalError(400, "invalid_selection", "Provide a valid report selection and its required attachment.") from exc
        if not preparing.acquire(blocking=False):
            raise PortalError(503, "publisher_busy", "Other reports are being prepared. Try again shortly.")
        approval_id = None
        kept = False
        try:
            manifest, details = checked_selection(selection, principal)
            encoded = encode_manifest(manifest) if selection.include_snapshot else None
            if parts:
                uploaded = parts[0].stream.read(FILE_LIMITS["rdl"] + 1)
                if not uploaded or len(uploaded) > FILE_LIMITS["rdl"]:
                    raise PortalError(413, "asset_size_invalid", "Choose an RDL attachment of up to 1 MiB.")
                files = {"rdl": (parts[0].filename, uploaded, MEDIA_TYPES["rdl"])}
            else:
                files = {"excel": ("Report.xlsx", workbook_bytes(manifest), MEDIA_TYPES["excel"])}
            expires = time() + REVIEW_LIFETIME
            if encoded is not None:
                approval_id = approvals.save(principal.tenant_id, principal.actor_id, encoded,
                                             sha256(encoded).hexdigest(), expires_at=expires)
            package = package.model_copy(update={
                "source_id": sha256(manifest.source.id.encode()).hexdigest(),
                "source_revision": details["source_revision"], "snapshot_approval_id": approval_id,
            })
            command = ReportReview(package=package, view_actor_ids=selection.view_actor_ids,
                                   publication_id=selection.publication_id,
                                   expected_current_version_id=selection.expected_current_version_id).model_dump(exclude_none=True)
            result = portal_post("review", command, files, 200)
            expected_assets = {kind: sha256(content).hexdigest() for kind, (_, content, _) in files.items()}
            expected_snapshot = sha256(encoded).hexdigest() if encoded is not None else None
            try:
                token = FINGERPRINT.validate_python(result.pop("review_token"))
                actual_assets = {asset["kind"]: asset["sha256"] for asset in result["assets"]}
                if actual_assets != expected_assets or result["snapshot_sha256"] != expected_snapshot:
                    raise ValueError("Portal reviewed different content")
            except (KeyError, TypeError, ValueError) as exc:
                raise PortalError(502, "invalid_portal_response", "The Portal could not confirm the reviewed content.") from exc
            review_id = uuid4().hex
            with reviews_lock:
                for key in [key for key, prepared in reviews.items() if prepared.expires_at <= time()]:
                    del reviews[key]
                if sum(prepared.receipt is None for prepared in reviews.values()) >= MAX_REVIEWS:
                    raise PortalError(503, "publisher_busy", "Too many open reviews. Try again when a review expires.")
                # A completed review only needs its receipt and row preview.
                # Bound the number of those previews retained within the retry window.
                completed = [key for key, prepared in reviews.items() if prepared.receipt is not None]
                if len(completed) >= MAX_REVIEWS:
                    del reviews[completed[0]]
                reviews[review_id] = PreparedReport(
                    selection, details["source_revision"], session["csrf_token"], expires, manifest,
                    {**command, "review_token": token}, files,
                )
                kept = True
            return jsonify(review_id=review_id, expires_at=int(expires), selection=details,
                           columns=[column.model_dump() for column in selection.columns],
                           preview=page(manifest, 0), include_snapshot=selection.include_snapshot, **result)
        finally:
            preparing.release()
            if approval_id is not None and not kept:
                approvals.discard_report(approval_id)

    @bp.get("/reviews/<review_id>/rows")
    def review_rows(review_id):
        publisher()
        prepared = lookup(review_id)
        offset = request.args.get("offset", "0")
        if not offset.isascii() or not offset.isdecimal() or len(offset) > 5 or int(offset) > len(prepared.manifest.rows):
            raise PortalError(400, "invalid_offset", "Choose an offset in the reviewed result.")
        return jsonify(page(prepared.manifest, int(offset)))

    @bp.post("/reviews/<review_id>/release")
    def release(review_id):
        principal = publisher()
        prepared = lookup(review_id)
        try:
            confirmation = ReleaseConfirmation.model_validate(request.get_json(silent=True))
        except ValidationError as exc:
            raise PortalError(400, "invalid_release", "Confirm the reviewed output before release.") from exc
        if confirmation.confirm_snapshot != prepared.selection.include_snapshot:
            raise PortalError(400, "snapshot_confirmation_required", "Confirm the companion snapshot separately.")
        with prepared.lock:
            if prepared.receipt is not None:
                return jsonify(prepared.receipt), 201
            if not prepared.attempted:
                try:
                    _, details = checked_selection(prepared.selection, principal)
                except PortalError as exc:
                    raise PortalError(409, "selection_changed", "The source changed or became unavailable. Review it again.") from exc
                if not compare_digest(details["source_revision"], prepared.revision):
                    raise PortalError(409, "selection_changed", "The source changed. Review the current selection again.")
            # If the response is lost, replay the already-confirmed submission
            # with the same key and files. The Portal owns release idempotency.
            prepared.attempted = True
            try:
                receipt = portal_post("releases", prepared.command, prepared.files, 201, key=review_id)
                publication_id = VERSION_ID.validate_python(receipt.get("publication_id"))
                version_id = VERSION_ID.validate_python(receipt.get("version_id"))
            except PortalError as exc:
                if exc.status < 500:
                    prepared.attempted = False
                raise
            except ValidationError as exc:
                raise PortalError(502, "invalid_portal_response", "The Portal receipt was incomplete. Retry the same release.") from exc
            stable = f"http://localhost:{portal_ui_port}/publications/{publication_id}"
            prepared.receipt = {**receipt, "stable_url": stable, "pinned_url": f"{stable}/versions/{version_id}"}
            prepared.files.clear()
            prepared.command.clear()
            return jsonify(prepared.receipt), 201

    app.register_blueprint(bp)
