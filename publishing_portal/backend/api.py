"""Standalone Flask entry point with deployment-supplied trust boundaries."""

from hashlib import sha256
from hmac import compare_digest, digest
from io import BytesIO
from json import dumps
from pathlib import Path
import sqlite3
from typing import Callable

from flask import Flask, Request, jsonify, request, send_file
from pydantic import TypeAdapter, ValidationError
from werkzeug.exceptions import RequestEntityTooLarge

from .report_assets import FILE_LIMITS, REPORT_REQUEST_LIMIT, ReportRelease, ReportReview, UploadedAsset
from .snapshots import ApprovalLoader, Id, PortalError, Principal, ReleaseCommand, SnapshotStore, VersionId


IdentityResolver = Callable[[Request], Principal | None]
_REQUEST_KEY = TypeAdapter(Id)
_VERSION_ID = TypeAdapter(VersionId)
_REPORT_WRITES = {"review_report", "release_report"}


class PortalRequest(Request):
    @property
    def max_content_length(self) -> int | None:
        if self.endpoint in _REPORT_WRITES:
            return REPORT_REQUEST_LIMIT
        return super().max_content_length


def create_app(
    *,
    database_path: Path,
    resolve_identity: IdentityResolver,
    load_approved_table: ApprovalLoader,
    report_review_key: bytes | None = None,
    local_report_tenant: str | None = None,
) -> Flask:
    if not callable(resolve_identity) or not callable(load_approved_table):
        raise ValueError("Configure the Portal identity resolver and approved table loader")
    app = Flask(__name__, static_folder=None)
    app.request_class = PortalRequest
    app.config["MAX_CONTENT_LENGTH"] = 16 * 1024
    store = SnapshotStore(database_path)

    def identity() -> Principal:
        try:
            principal = resolve_identity(request._get_current_object())
        except PortalError:
            raise
        except Exception as exc:
            raise PortalError(503, "identity_unavailable", "The identity service is unavailable.") from exc
        if not isinstance(principal, Principal):
            raise PortalError(401, "authentication_required", "A verified identity is required.")
        return principal

    def approved_table(principal, approval_id):
        try:
            return load_approved_table(principal, approval_id)
        except Exception as exc:
            raise PortalError(503, "approval_unavailable", "The approval service is unavailable.") from exc

    @app.after_request
    def disable_caching(response):
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.errorhandler(PortalError)
    def portal_error(exc):
        return jsonify(error=str(exc), code=exc.code), exc.status

    @app.errorhandler(RequestEntityTooLarge)
    def request_too_large(_exc):
        if request.endpoint in _REPORT_WRITES:
            return jsonify(error="The report request exceeds 10 MiB.", code="request_too_large"), 413
        if request.path in {"/api/publishing/v1/selections/preview", "/api/publishing/v1/selections/approve"}:
            return jsonify(error="The selection request exceeds 5 MiB.", code="request_too_large"), 413
        return jsonify(error="The release request exceeds 16 KiB.", code="request_too_large"), 413

    @app.errorhandler(sqlite3.Error)
    @app.errorhandler(ValidationError)
    def storage_error(_exc):
        return jsonify(error="Private release storage is unavailable.", code="storage_unavailable"), 503

    @app.post("/api/publishing/v1/releases")
    def release():
        principal = identity()
        payload = request.get_json(silent=True)
        try:
            command = ReleaseCommand.model_validate(payload)
            request_key = _REQUEST_KEY.validate_python(request.headers.get("Idempotency-Key"), strict=True)
        except ValidationError as exc:
            raise PortalError(400, "invalid_release", "A valid release command and Idempotency-Key are required.") from exc
        return jsonify(store.release(principal, request_key, command, approved_table)), 201

    @app.get("/api/publishing/v1/publications")
    def list_publications():
        return jsonify(publications=store.list_visible(identity()))

    def validate_release_path(publication_id, version_id):
        try:
            _VERSION_ID.validate_python(publication_id)
            if version_id is not None:
                _VERSION_ID.validate_python(version_id)
        except ValidationError as exc:
            raise PortalError(404, "release_not_found", "The requested release is unavailable.") from exc

    @app.get("/api/publishing/v1/publications/<publication_id>")
    @app.get("/api/publishing/v1/publications/<publication_id>/versions/<version_id>")
    def resolve(publication_id: str, version_id: str | None = None):
        principal = identity()
        validate_release_path(publication_id, version_id)
        return jsonify(store.resolve(principal, publication_id, version_id))

    @app.get("/api/publishing/v1/reports")
    def list_reports():
        return jsonify(reports=store.list_reports(identity()))

    @app.post("/api/publishing/v1/reports/<publication_id>/withdraw")
    def withdraw_report(publication_id):
        principal = identity()
        validate_release_path(publication_id, None)
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or set(body) != {"expected_current_version_id"}:
            raise PortalError(400, "invalid_withdrawal", "Provide the expected current version ID.")
        try:
            expected = _VERSION_ID.validate_python(body["expected_current_version_id"], strict=True)
        except ValidationError as exc:
            raise PortalError(400, "invalid_withdrawal", "Provide the expected current version ID.") from exc
        return jsonify(store.withdraw(principal, publication_id, expected))

    @app.get("/api/publishing/v1/reports/<publication_id>")
    @app.get("/api/publishing/v1/reports/<publication_id>/versions/<version_id>")
    def resolve_report(publication_id: str, version_id: str | None = None):
        principal = identity()
        validate_release_path(publication_id, version_id)
        return jsonify(store.resolve_report(principal, publication_id, version_id))

    @app.get("/api/publishing/v1/reports/<publication_id>/assets/<asset_id>")
    @app.get("/api/publishing/v1/reports/<publication_id>/versions/<version_id>/assets/<asset_id>")
    def download_asset(publication_id: str, asset_id: str, version_id: str | None = None):
        principal = identity()
        validate_release_path(publication_id, version_id)
        summary, content = store.download_asset(principal, publication_id, version_id, asset_id)
        response = send_file(
            BytesIO(content), mimetype=summary["media_type"], as_attachment=True,
            download_name=summary["filename"], conditional=False, etag=False,
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    def read_report_request(model):
        principal = identity()
        if (not principal.can_publish or principal.tenant_id != local_report_tenant
                or principal.actor_id not in {"dev", "admin"} or report_review_key is None):
            raise PortalError(403, "publish_forbidden", "This identity cannot publish reports.")
        try:
            commands = request.form.getlist("command")
            if (request.mimetype != "multipart/form-data" or set(request.form) != {"command"}
                    or len(commands) != 1 or len(commands[0]) > 8192 or set(request.files) - FILE_LIMITS.keys()):
                raise ValueError("Invalid multipart fields")
            command = model.model_validate_json(commands[0])
            uploads = []
            for kind, limit in FILE_LIMITS.items():
                parts = request.files.getlist(kind)
                if len(parts) > 1 or parts and not parts[0].filename:
                    raise ValueError("Invalid file part")
                if parts:
                    content = parts[0].stream.read(limit + 1)
                    if not content or len(content) > limit:
                        raise PortalError(413, "asset_size_invalid", "The attachment is empty or exceeds the format limit.")
                    uploads.append(UploadedAsset(kind, parts[0].filename, content))
            if not uploads and not command.package.snapshot_approval_id:
                raise ValueError("Report requires an approved asset or snapshot")
        except ValueError as exc:
            raise PortalError(400, "invalid_report_package", "Provide a valid multipart report command.") from exc
        if command.view_actor_ids != ["user"]:
            raise PortalError(403, "report_recipient_forbidden", "The report recipient must be the local reader.")
        return principal, command, uploads

    def report_proof(principal, command, uploads):
        command_data = command.model_dump(exclude={"review_token"})
        submission = dumps(
            {"command": command_data, "uploads": [upload.fingerprint() for upload in uploads]},
            sort_keys=True, separators=(",", ":"),
        )
        approval_id = command.package.snapshot_approval_id
        snapshot = store.approved_snapshot(principal, approval_id, approved_table) if approval_id else None
        signed = dumps([
            "portal-report-v1", principal.tenant_id, principal.actor_id, submission,
            sha256(snapshot).hexdigest() if snapshot is not None else None,
        ], separators=(",", ":")).encode()
        return snapshot, digest(report_review_key, signed, "sha256").hex()

    @app.post("/api/publishing/v1/reports/review")
    def review_report():
        principal, command, uploads = read_report_request(ReportReview)
        assets = [upload.inspect() for upload in uploads]
        snapshot, token = report_proof(principal, command, uploads)
        return jsonify(
            package=command.package.model_dump(exclude={"source_id", "source_revision", "snapshot_approval_id"}),
            view_actor_ids=command.view_actor_ids,
            assets=[{**asset.describe(), **asset.metadata} for asset in assets],
            snapshot_sha256=sha256(snapshot).hexdigest() if snapshot is not None else None,
            review_token=token,
        )

    @app.post("/api/publishing/v1/reports/releases")
    def release_report():
        principal, command, uploads = read_report_request(ReportRelease)
        try:
            request_key = _REQUEST_KEY.validate_python(request.headers.get("Idempotency-Key"), strict=True)
        except ValidationError as exc:
            raise PortalError(400, "invalid_release", "A valid Idempotency-Key is required.") from exc
        command_json = dumps(
            {"report": command.model_dump(), "uploads": [upload.fingerprint() for upload in uploads]},
            sort_keys=True, separators=(",", ":"),
        )
        replay = store.replay_report(principal, request_key, command_json)
        if replay is not None:
            return jsonify(replay), 201
        snapshot, token = report_proof(principal, command, uploads)
        if not compare_digest(token, command.review_token):
            raise PortalError(409, "report_review_changed", "The submission changed. Review it again before releasing.")
        assets = [upload.inspect() for upload in uploads]
        return jsonify(store.release_report(principal, request_key, command, command_json, assets, snapshot)), 201

    return app
