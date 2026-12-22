"""Private test-tenant operations. Store only fixed request metadata, never payloads or URLs."""

from contextlib import closing, contextmanager
from datetime import datetime, timezone
from hmac import compare_digest, digest
import json
import re
import sqlite3
from time import monotonic, time
from uuid import uuid4

from flask import Blueprint, g, jsonify, request
import requests

from backend.datastream_accounts import local_roles, read_settings, replace_settings
from publishing_portal.backend.snapshots import PortalError


ADMIN = "/api/publishing/v1/admin"
RETENTION = 5000
PAGE_SIZE = 40
SERVICES = {"hub": "/ready", "devstream": "/api/ready", "publishing": "/api/publishing/v1/ready"}


def audit_path(settings):
    return settings.with_suffix(".audit.db")


@contextmanager
def audit(settings):
    with closing(sqlite3.connect(audit_path(settings), timeout=3)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("""CREATE TABLE IF NOT EXISTS events(
            id INTEGER PRIMARY KEY, tenant TEXT, timestamp TEXT, service TEXT, action TEXT,
            actor TEXT, target TEXT, change TEXT, result TEXT, status INTEGER, code TEXT,
            duration_ms INTEGER, request_id TEXT)""")
        db.execute("""CREATE TABLE IF NOT EXISTS signins(
            tenant TEXT, actor TEXT, timestamp TEXT, PRIMARY KEY(tenant, actor))""")
        yield db


def now():
    return datetime.now(timezone.utc).isoformat()


def record(db, tenant, service, action, status, code="", duration=None):
    timestamp = now()
    actor = getattr(g, "actor", "")
    result = "success" if status < 400 else "denied" if status in (401, 403) else "failed"
    if action == "sign_in" and status == 200:
        db.execute("INSERT OR REPLACE INTO signins VALUES (?,?,?)", (tenant, actor, timestamp))
    db.execute("""INSERT INTO events VALUES (NULL,?,?,?,?,?,?,?,?,?,?,?,?)""",
               (tenant, timestamp, service, action, actor, getattr(g, "target", ""),
                getattr(g, "change", ""), result, status, code, duration, g.request_id))
    db.execute("DELETE FROM events WHERE id <= (SELECT max(id) FROM events) - ?", (RETENTION,))


def trace_headers(accounts):
    proof = digest(accounts.session_secret.encode(), b"trace:" + g.request_id.encode(), "sha256")
    return {"X-Request-ID": g.request_id, "X-Datastream-Trace": proof.hex()}


def observe(app, service, settings, accounts):
    @app.before_request
    def begin_request():
        g.start = monotonic()
        g.request_id = uuid4().hex
        forwarded = request.headers.get("X-Request-ID", "")
        if service == "publishing" and re.fullmatch("[a-f0-9]{32}", forwarded):
            expected = digest(accounts.session_secret.encode(), b"trace:" + forwarded.encode(), "sha256").hex()
            if compare_digest(request.headers.get("X-Datastream-Trace", "").encode(), expected.encode()):
                g.request_id = forwarded

    @app.after_request
    def finish_request(response):
        response.headers["X-Request-ID"] = g.request_id
        hub_request = request.blueprint == "administration" or request.endpoint in {"sign_in", "current_session", "sign_out"}
        if hub_request:
            response.headers["Cache-Control"] = "private, no-store"
        if getattr(g, "recorded", False) or not request.path.startswith("/api/"):
            return response
        action = (request.endpoint or "unknown").split(".")[-1]
        if action == "sign_in" and not getattr(g, "actor", None):
            body = request.get_json(silent=True) if request.content_length and request.content_length <= 1024 else None
            name = body.get("username") if isinstance(body, dict) else None
            if isinstance(name, str) and name in local_roles(accounts):
                g.actor = name
        code = ""
        if response.status_code >= 400:
            body = response.get_json(silent=True) if response.is_json and not response.is_streamed else None
            if isinstance(body, dict):
                error = body.get("error")
                value = error.get("code") if isinstance(error, dict) else body.get("code")
                if isinstance(value, str) and re.fullmatch("[a-zA-Z_]{2,60}", value):
                    code = value
            code = code or f"http_{response.status_code}"
        duration = round(1000 * (monotonic() - g.start))
        try:
            with audit(settings) as db:
                source = "hub" if hub_request and app.config.get("MONITOR_PORTS") else service
                record(db, accounts.tenant_id, source, action, response.status_code, code, duration)
        except sqlite3.Error:
            app.logger.warning("Activity history unavailable")
        return response


def probe(service, port):
    if not port:
        return "unconfigured"
    try:
        with requests.Session() as client:
            client.trust_env = False
            response = client.get(f"http://127.0.0.1:{int(port)}{SERVICES[service]}",
                                  timeout=(.5, 1), allow_redirects=False)
            if response.status_code == 200 and response.json().get("service") == service:
                checked = float(response.headers.get("X-Checked-At", 0))
                return "healthy" if abs(time() - checked) < 60 else "stale"
    except (requests.RequestException, ValueError, AttributeError):
        pass
    return "unavailable"


def ready(service, ok=True):
    return jsonify(service=service), 200 if ok else 503, {"X-Checked-At": str(time()), "Cache-Control": "no-store"}


def register_admin(app, settings, accounts, resolve, ports):
    tenant = accounts.tenant_id
    bp = Blueprint("administration", __name__, url_prefix=ADMIN)

    @bp.before_request
    def authorize():
        principal = resolve(request)
        if principal is None:
            raise PortalError(401, "authentication_required", "Sign in again.")
        if principal.tenant_id != tenant or not getattr(principal, "can_admin", False):
            raise PortalError(403, "admin_required", "Administrator access is required.")
        g.actor = principal.actor_id

    def members():
        return [c for c in read_settings(settings).credentials
                if c.tenant_id == tenant and c.actor_id in local_roles(accounts)]

    @bp.get("/accounts")
    def list_accounts():
        with audit(settings) as db:
            last = dict(db.execute("SELECT actor,timestamp FROM signins WHERE tenant=?", (tenant,)))
        return jsonify(tenant=tenant, accounts=[{
            "actor": c.actor_id, "enabled": c.enabled, "last_sign_in": last.get(c.actor_id),
            "can_admin": c.enabled and c.actor_id == "admin",
            "can_open_devstream": c.enabled and c.actor_id != "user",
            "can_publish": c.enabled and c.can_publish and c.actor_id != "user",
        } for c in members()])

    @bp.post("/accounts/<actor>")
    def change_account(actor):
        data = request.get_json(silent=True)
        if (not isinstance(data, dict) or len(data) != 1 or not set(data) <= {"enabled", "can_publish"}
                or type(next(iter(data.values()))) is not bool):
            raise PortalError(400, "invalid_change", "Provide one account setting.")
        key, value = next(iter(data.items()))
        if actor not in local_roles(accounts):
            raise PortalError(404, "unknown_account", "Choose a test account.")
        g.target = actor
        g.change = f"{key}={str(value).lower()}"
        if key == "can_publish" and actor != "dev":
            raise PortalError(403, "fixed_role", "Only developer publishing can be changed.")
        if actor == "admin" and not value:
            raise PortalError(409, "last_admin", "Keep the last administrator enabled.")
        with audit(settings) as db:
            # Serialize settings replacements across Hub workers and the Portal process.
            db.execute("BEGIN IMMEDIATE")
            authorize()
            raw = json.loads(settings.read_bytes())
            entry = next((c for c in raw["credentials"] if c["tenant_id"] == tenant and c["actor_id"] == actor), None)
            if entry is None:
                raise PortalError(404, "unknown_account", "Choose a test account.")
            if key == "enabled" and entry.get(key, True) != value:
                entry["session_version"] = entry.get("session_version", 0) + 1
            entry[key] = value
            record(db, tenant, "hub", "change_account", 200, duration=round((monotonic() - g.start) * 1000))
            replace_settings(settings, raw)
        g.recorded = True
        return jsonify(updated=actor)

    @bp.get("/events")
    def activity():
        args = request.args
        where, values = ["tenant=?"], [tenant]
        for field in ("service", "action", "result", "request_id"):
            if args.get(field):
                where.append(f"{field}=?")
                values.append(args[field][:128])
        if args.get("account"):
            where.append("(actor=? OR target=?)")
            values.extend([args["account"][:128]] * 2)
        if args.get("q"):
            where.append("instr(lower(action||' '||actor||' '||target||' '||change||' '||code||' '||request_id),lower(?))>0")
            values.append(args["q"][:128])
        if args.get("security") == "1":
            where.append("(status IN (401,403) OR code='release_not_found' OR action='change_account' "
                         "OR (action='sign_in' AND status>=400))")
        try:
            if args.get("before"):
                where.append("id<?")
                values.append(int(args["before"][:16]))
            if args.get("since"):
                where.append("timestamp>=?")
                values.append(datetime.fromisoformat(args["since"]).astimezone(timezone.utc).isoformat())
        except (ValueError, OverflowError):
            raise PortalError(400, "invalid_filter", "Check the date and page.") from None
        with audit(settings) as db:
            rows = db.execute("SELECT * FROM events WHERE " + " AND ".join(where) + " ORDER BY id DESC LIMIT ?",
                              [*values, PAGE_SIZE + 1]).fetchall()
        return jsonify(events=[dict(row) for row in rows[:PAGE_SIZE]],
                       before=rows[PAGE_SIZE - 1]["id"] if len(rows) > PAGE_SIZE else None)

    @bp.get("/monitoring")
    def monitoring():
        services = []
        for name in SERVICES:
            start = monotonic()
            state = probe(name, ports.get(name))
            elapsed = round((monotonic() - start) * 1000)
            with audit(settings) as db:
                if state in {"unavailable", "stale"}:
                    record(db, tenant, name, "health_check", 503, "dependency_" + state, elapsed)
                summary = db.execute("""SELECT count(*) requests, coalesce(sum(status>=400),0) failures,
                    round(avg(duration_ms)) mean_ms FROM (SELECT status,duration_ms FROM events
                    WHERE tenant=? AND service=? ORDER BY id DESC LIMIT 100)""", (tenant, name)).fetchone()
            services.append(dict(service=name, state=state, checked_at=now(), duration_ms=elapsed, **summary))
        return jsonify(services=services)

    @bp.errorhandler(OSError)
    @bp.errorhandler(sqlite3.Error)
    @bp.errorhandler(ValueError)
    def unavailable(_exc):
        return jsonify(code="admin_unavailable", error="Check private account and audit storage."), 503

    app.register_blueprint(bp)
