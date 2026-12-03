"""Standalone Flask entry point with deployment-supplied trust boundaries."""

from pathlib import Path
import sqlite3
from typing import Callable

from flask import Flask, Request, jsonify, request
from pydantic import TypeAdapter, ValidationError
from werkzeug.exceptions import RequestEntityTooLarge

from .snapshots import ApprovalLoader, Id, PortalError, Principal, ReleaseCommand, SnapshotStore, VersionId


IdentityResolver = Callable[[Request], Principal | None]
_REQUEST_KEY = TypeAdapter(Id)
_VERSION_ID = TypeAdapter(VersionId)


def create_app(
    *,
    database_path: Path,
    resolve_identity: IdentityResolver,
    load_approved_table: ApprovalLoader,
) -> Flask:
    if not callable(resolve_identity) or not callable(load_approved_table):
        raise ValueError("Configure the Portal identity resolver and approved table loader")
    app = Flask(__name__, static_folder=None)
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

    @app.get("/api/publishing/v1/publications/<publication_id>")
    @app.get("/api/publishing/v1/publications/<publication_id>/versions/<version_id>")
    def resolve(publication_id: str, version_id: str | None = None):
        principal = identity()
        try:
            _VERSION_ID.validate_python(publication_id)
            if version_id is not None:
                _VERSION_ID.validate_python(version_id)
        except ValidationError as exc:
            raise PortalError(404, "release_not_found", "The requested release is unavailable.") from exc
        return jsonify(store.resolve(principal, publication_id, version_id))

    return app
