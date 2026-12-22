"""Opt-in Datastream browser sessions for the local development service."""

from collections.abc import Callable
from datetime import timedelta
from hashlib import sha256
from hmac import compare_digest, digest
from secrets import token_urlsafe
from time import time

from flask import Flask, Request, g, jsonify, request, session

from .snapshots import PortalError, Principal


VerifyAccount = Callable[[str, str], Principal | None]


def credential_proof(secret_key: str, password_digest: str) -> str:
    return digest(secret_key.encode("utf-8"), bytes.fromhex(password_digest), "sha256").hex()


def register_test_accounts(app: Flask, secret_key: str, verify: VerifyAccount) -> Callable[[Request], Principal | None]:
    app.config.update(
        SECRET_KEY=secret_key,
        SESSION_COOKIE_NAME="datastream_test_session",
        SESSION_COOKIE_PATH="/api/publishing/v1",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict",
        PERMANENT_SESSION_LIFETIME=timedelta(hours=4),
        SESSION_REFRESH_EACH_REQUEST=False,
    )

    def local_request(req: Request) -> bool:
        # The test service is loopback-only, including behind a local frontend proxy.
        host = req.host if req.host == "[::1]" else req.host.rsplit(":", 1)[0]
        return req.remote_addr in {"127.0.0.1", "::1"} and host in {"localhost", "127.0.0.1", "[::1]"}

    def resolve(req: Request) -> Principal | None:
        if not local_request(req):
            return None
        username, proof = session.get("username"), session.get("credential_proof")
        if not isinstance(username, str) or not isinstance(proof, str) or session.get("expires_at", 0) <= time():
            return None
        principal = verify(username, proof)
        if principal and (session.get("tenant") != principal.tenant_id or
                          session.get("version") != principal.session_version):
            return None
        if principal:
            g.actor = principal.actor_id
        if principal and req.method not in {"GET", "HEAD", "OPTIONS"}:
            csrf = req.headers.get("X-Datastream-CSRF", "")
            if not csrf.isascii() or not compare_digest(csrf, session.get("csrf_token", "")):
                raise PortalError(403, "csrf_required", "Refresh your session and try again.")
        return principal

    def session_response(principal: Principal):
        return jsonify(**principal.model_dump(), csrf_token=session["csrf_token"], expires_at=session["expires_at"])

    @app.post("/api/publishing/v1/test-session")
    def sign_in():
        if not local_request(request) or request.headers.get("X-Datastream-Test-Login") != "1":
            raise PortalError(403, "test_login_forbidden", "Test sign-in requires a local Datastream request.")
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or body.keys() != {"username", "password"}:
            raise PortalError(400, "invalid_test_login", "Provide a test username and password.")
        username, password = body["username"], body["password"]
        if not isinstance(username, str) or not isinstance(password, str) or len(password) != 43 or not password.isascii():
            raise PortalError(401, "invalid_test_credentials", "Test credentials were rejected.")
        # Store a keyed proof in the signed session instead of the password or its stored digest.
        proof = credential_proof(secret_key, sha256(password.encode("ascii")).hexdigest())
        principal = verify(username, proof)
        if principal is None:
            raise PortalError(401, "invalid_test_credentials", "Test credentials were rejected.")
        session.clear()
        session.permanent = True
        g.actor = username
        session.update(username=username, credential_proof=proof, csrf_token=token_urlsafe(32),
                       version=principal.session_version, tenant=principal.tenant_id,
                       expires_at=int(time() + app.permanent_session_lifetime.total_seconds()))
        return session_response(principal)

    @app.get("/api/publishing/v1/test-session")
    def current_session():
        principal = resolve(request)
        if principal is None:
            raise PortalError(401, "authentication_required", "A verified identity is required.")
        return session_response(principal)

    @app.delete("/api/publishing/v1/test-session")
    def sign_out():
        if resolve(request) is None:
            raise PortalError(401, "authentication_required", "A verified identity is required.")
        session.clear()
        return "", 204

    return resolve
