"""Private, versioned table releases backed by a Portal-owned SQLite file."""

from contextlib import closing, contextmanager
from datetime import date, datetime, timezone
from hashlib import sha256
from json import JSONEncoder, dumps, loads
from pathlib import Path
import re
import sqlite3
from typing import TYPE_CHECKING, Annotated, Callable, Literal, Mapping
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

if TYPE_CHECKING:
    from .report_assets import ReportAsset, ReportRelease


Id = Annotated[str, StringConstraints(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_:@.-]+$")]
VersionId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
CellText = Annotated[str, StringConstraints(max_length=4096)]
Fingerprint = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Cell = CellText | int | bool | None
MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024
DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?")


class StrictModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)


class Principal(StrictModel):
    tenant_id: Id
    actor_id: Id
    can_publish: bool = False


class Column(StrictModel):
    id: Id
    label: Label
    type: Literal["text", "integer", "decimal", "date", "boolean"]


def _valid_cell(value: Cell, kind: str) -> bool:
    if value is None:
        return True
    if kind == "integer":
        return type(value) is int and -(2**53 - 1) <= value <= 2**53 - 1
    if kind == "boolean":
        return type(value) is bool
    if not isinstance(value, str):
        return False
    if kind == "decimal":
        return len(value) <= 64 and DECIMAL.fullmatch(value) is not None
    if kind == "date":
        try:
            return date.fromisoformat(value).isoformat() == value
        except ValueError:
            return False
    return True


class SourceReference(StrictModel):
    kind: Literal["datahub", "workspace", "slipstream_export"]
    id: Id
    fingerprint: Fingerprint


class TableSnapshot(StrictModel):
    schema_version: int
    asset_type: Literal["table"]
    delivery_mode: Literal["snapshot"]
    title: Label
    as_of: Annotated[str, StringConstraints(max_length=10)]
    scope_label: Label
    source: SourceReference
    columns: Annotated[list[Column], Field(min_length=1, max_length=100)]
    rows: Annotated[list[Annotated[list[Cell], Field(max_length=100)]], Field(max_length=10_000)]

    @model_validator(mode="after")
    def validate_table(self):
        if self.schema_version != 1 or not _valid_cell(self.as_of, "date"):
            raise ValueError("Invalid manifest version or as-of date")
        if len({column.id for column in self.columns}) != len(self.columns):
            raise ValueError("Column IDs must be unique")
        for row in self.rows:
            if len(row) != len(self.columns) or any(
                not _valid_cell(value, column.type) for value, column in zip(row, self.columns)
            ):
                raise ValueError("Row does not match the approved column types")
        return self


class ApprovedTable(StrictModel):
    approval_id: Id
    tenant_id: Id
    publisher_actor_id: Id
    manifest: TableSnapshot


class ReleaseTarget(StrictModel):
    publication_id: VersionId | None = None
    expected_current_version_id: VersionId | None = None
    view_actor_ids: Annotated[list[Id], Field(min_length=1, max_length=100)]

    @model_validator(mode="after")
    def validate_target(self):
        if (self.publication_id is None) != (self.expected_current_version_id is None):
            raise ValueError("Publication and expected version must be supplied together")
        if len(set(self.view_actor_ids)) != len(self.view_actor_ids):
            raise ValueError("View subjects must be unique")
        return self


class ReleaseCommand(ReleaseTarget):
    approval_id: Id


# The deployment supplies a server-side lookup of an immutable, approved result.
ApprovalLoader = Callable[[Principal, str], Mapping | None]


class PortalError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def _not_found() -> PortalError:
    return PortalError(404, "release_not_found", "The requested release is unavailable.")


def _approval_not_found() -> PortalError:
    return PortalError(404, "approval_not_found", "The approved table is unavailable.")


def encode_manifest(manifest: TableSnapshot) -> bytes:
    encoder = JSONEncoder(ensure_ascii=False, separators=(",", ":"))
    content = bytearray()
    for chunk in encoder.iterencode(manifest.model_dump()):
        content.extend(chunk.encode("utf-8"))
        if len(content) > MAX_SNAPSHOT_BYTES:
            raise PortalError(422, "snapshot_too_large", "The approved snapshot exceeds 4 MiB.")
    return bytes(content)


SCHEMA = """
CREATE TABLE IF NOT EXISTS publications (
    publication_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    owner_actor_id TEXT NOT NULL,
    current_version_id TEXT REFERENCES releases(version_id)
);
CREATE TABLE IF NOT EXISTS releases (
    version_id TEXT PRIMARY KEY,
    publication_id TEXT NOT NULL REFERENCES publications(publication_id),
    publisher_actor_id TEXT NOT NULL,
    released_at TEXT NOT NULL,
    approval_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshot_content (
    version_id TEXT PRIMARY KEY REFERENCES releases(version_id),
    manifest BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS withdrawals (
    publication_id TEXT PRIMARY KEY REFERENCES publications(publication_id),
    version_id TEXT NOT NULL REFERENCES releases(version_id),
    withdrawn_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS view_grants (
    version_id TEXT NOT NULL REFERENCES releases(version_id),
    actor_id TEXT NOT NULL,
    PRIMARY KEY (version_id, actor_id)
);
CREATE TABLE IF NOT EXISTS release_requests (
    tenant_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    request_key TEXT NOT NULL,
    command TEXT NOT NULL,
    version_id TEXT NOT NULL REFERENCES releases(version_id),
    PRIMARY KEY (tenant_id, actor_id, request_key)
);
CREATE TABLE IF NOT EXISTS report_packages (
    version_id TEXT PRIMARY KEY REFERENCES releases(version_id),
    manifest BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS report_assets (
    version_id TEXT NOT NULL REFERENCES report_packages(version_id),
    asset_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    details TEXT NOT NULL,
    content BLOB NOT NULL,
    PRIMARY KEY (version_id, asset_id)
);
"""

REPORT_STORAGE_LIMIT = 256 * 1024 * 1024
REPORT_VERSION_LIMIT = 1_000


def _metadata(release: sqlite3.Row) -> dict:
    return {
        "schema_version": 1,
        "publication_id": release["publication_id"],
        "version_id": release["version_id"],
        "publisher_actor_id": release["publisher_actor_id"],
        "released_at": release["released_at"],
    }


class SnapshotStore:
    def __init__(self, database_path: Path):
        if not database_path.is_absolute():
            raise ValueError("Configure an absolute private Portal database path")
        self._path = database_path.resolve()
        if self._path.is_relative_to(Path(__file__).resolve().parents[1]):
            raise ValueError("The private database must be outside the Portal web application")
        with closing(self._connect()) as db:
            db.executescript(SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self._path, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("PRAGMA synchronous = FULL")
        return db

    @contextmanager
    def _write(self):
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def _replay(db, request_identity: tuple[str, str, str], command: str) -> sqlite3.Row | None:
        row = db.execute(
            """SELECT r.*, q.command FROM release_requests q JOIN releases r USING (version_id)
               WHERE q.tenant_id = ? AND q.actor_id = ? AND q.request_key = ?""",
            request_identity,
        ).fetchone()
        if row is None:
            return None
        if row["command"] != command:
            raise PortalError(409, "idempotency_conflict", "This request key belongs to a different release command.")
        return row

    @staticmethod
    def _check_target(db, principal: Principal, command: ReleaseTarget, *, report: bool = False) -> None:
        if command.publication_id is None:
            return
        row = db.execute(
            """SELECT current_version_id FROM publications
               WHERE publication_id = ? AND tenant_id = ? AND owner_actor_id = ?""",
            (command.publication_id, principal.tenant_id, principal.actor_id),
        ).fetchone()
        if row is None:
            raise _not_found()
        if row["current_version_id"] != command.expected_current_version_id:
            raise PortalError(409, "version_conflict", "The expected current release has changed.")
        if not report and db.execute(
            "SELECT 1 FROM report_packages WHERE version_id = ?", (row["current_version_id"],)
        ).fetchone():
            raise PortalError(409, "use_report_release", "Update this report through the report release endpoint.")

    @staticmethod
    def _read_snapshot(db, row) -> bytes | None:
        snapshot = db.execute(
            "SELECT manifest FROM snapshot_content WHERE version_id = ?", (row["version_id"],)
        ).fetchone()
        return None if snapshot is None else snapshot["manifest"]

    @staticmethod
    def _insert_release(db, principal, command, request_identity, command_json, approval_id) -> sqlite3.Row:
        publication_id = command.publication_id or uuid4().hex
        version_id = uuid4().hex
        if command.publication_id is None:
            db.execute(
                "INSERT INTO publications VALUES (?, ?, ?, NULL)",
                (publication_id, principal.tenant_id, principal.actor_id),
            )
        db.execute(
            "INSERT INTO releases VALUES (?, ?, ?, ?, ?)",
            (version_id, publication_id, principal.actor_id, datetime.now(timezone.utc).isoformat(), approval_id),
        )
        db.executemany("INSERT INTO view_grants VALUES (?, ?)", [(version_id, actor) for actor in command.view_actor_ids])
        db.execute("INSERT INTO release_requests VALUES (?, ?, ?, ?, ?)", (*request_identity, command_json, version_id))
        return db.execute("SELECT * FROM releases WHERE version_id = ?", (version_id,)).fetchone()

    @staticmethod
    def _advance_release(db, release, manifest: bytes | None) -> None:
        if manifest is not None:
            db.execute("INSERT INTO snapshot_content VALUES (?, ?)", (release["version_id"], manifest))
            if SnapshotStore._read_snapshot(db, release) != manifest:
                raise sqlite3.DatabaseError("Snapshot content did not round-trip")
        db.execute(
            "UPDATE publications SET current_version_id = ? WHERE publication_id = ?",
            (release["version_id"], release["publication_id"]),
        )

    def release(self, principal: Principal, request_key: str, command: ReleaseCommand, load: ApprovalLoader) -> dict:
        if not principal.can_publish:
            raise PortalError(403, "publish_forbidden", "Publishing permission is required.")
        request_identity = (principal.tenant_id, principal.actor_id, request_key)
        # Keep the serialized field order used by existing idempotency receipts.
        command_json = dumps({
            "approval_id": command.approval_id,
            "publication_id": command.publication_id,
            "expected_current_version_id": command.expected_current_version_id,
            "view_actor_ids": sorted(command.view_actor_ids),
        }, separators=(",", ":"))

        # Read the replay record and current head from the same database snapshot.
        with closing(self._connect()) as db, db:
            db.execute("BEGIN")
            replay = self._replay(db, request_identity, command_json)
            if replay is not None:
                return _metadata(replay)
            self._check_target(db, principal, command)

        manifest = self.approved_snapshot(principal, command.approval_id, load)

        # Recheck the command and head under the write lock after the approval lookup.
        with self._write() as db:
            replay = self._replay(db, request_identity, command_json)
            if replay is not None:
                return _metadata(replay)
            self._check_target(db, principal, command)
            row = self._insert_release(db, principal, command, request_identity, command_json, command.approval_id)
            self._advance_release(db, row, manifest)
            return _metadata(row)

    @staticmethod
    def approved_snapshot(principal: Principal, approval_id: str, load: ApprovalLoader) -> bytes:
        approved = load(principal, approval_id)
        if approved is None:
            raise _approval_not_found()
        try:
            table = ApprovedTable.model_validate(approved)
            if (table.tenant_id, table.publisher_actor_id, table.approval_id) != (
                principal.tenant_id, principal.actor_id, approval_id
            ):
                raise _approval_not_found()
            return encode_manifest(table.manifest)
        except ValueError as exc:
            raise PortalError(422, "invalid_snapshot", "The approved table does not match the snapshot contract.") from exc

    def replay_report(self, principal: Principal, request_key: str, command_json: str) -> dict | None:
        with closing(self._connect()) as db:
            row = self._replay(
                db, (principal.tenant_id, principal.actor_id, request_key), command_json
            )
            return _metadata(row) if row is not None else None

    def release_report(
        self,
        principal: Principal,
        request_key: str,
        command: "ReportRelease",
        command_json: str,
        assets: "list[ReportAsset]",
        snapshot: bytes | None,
    ) -> dict:
        request_identity = (principal.tenant_id, principal.actor_id, request_key)
        manifest = command.package.model_dump_json().encode()
        files = []
        for asset in assets:
            summary = dumps(asset.describe(), ensure_ascii=False, separators=(",", ":"))
            details = dumps(asset.metadata, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            files.append((asset.kind, summary, details, asset.content))
        size = len(manifest) + len(snapshot or b"") + sum(
            len(summary.encode()) + len(details.encode()) + len(content) for _, summary, details, content in files
        )
        with self._write() as db:
            replay = self._replay(db, request_identity, command_json)
            if replay is not None:
                return _metadata(replay)
            self._check_target(db, principal, command, report=True)
            used = db.execute(
                """SELECT count(*) AS versions, coalesce(sum(
                          length(rp.manifest) + coalesce(length(s.manifest), 0) + coalesce((
                          SELECT sum(length(CAST(a.summary AS BLOB)) + length(CAST(a.details AS BLOB)) + length(a.content))
                          FROM report_assets a WHERE a.version_id = r.version_id), 0)), 0) AS bytes
                   FROM report_packages rp
                   JOIN releases r USING (version_id)
                   JOIN publications p USING (publication_id)
                   LEFT JOIN snapshot_content s USING (version_id)
                   WHERE p.tenant_id = ?""",
                (principal.tenant_id,),
            ).fetchone()
            if used["versions"] >= REPORT_VERSION_LIMIT or used["bytes"] + size > REPORT_STORAGE_LIMIT:
                raise PortalError(422, "report_storage_limit", "The tenant's report storage limit has been reached.")
            row = self._insert_release(db, principal, command, request_identity, command_json, command.review_token)
            version_id = row["version_id"]
            db.execute("INSERT INTO report_packages VALUES (?, ?)", (version_id, manifest))
            for asset_id, summary, details, content in files:
                db.execute("INSERT INTO report_assets VALUES (?, ?, ?, ?, ?)", (version_id, asset_id, summary, details, content))
                stored = db.execute("SELECT summary, details, content FROM report_assets WHERE version_id = ? AND asset_id = ?",
                                    (version_id, asset_id)).fetchone()
                if stored is None or tuple(stored) != (summary, details, content):
                    raise sqlite3.DatabaseError("Report asset did not round-trip")
            self._advance_release(db, row, snapshot)
            return _metadata(row)

    def withdraw(self, principal: Principal, publication_id: str, expected: str) -> dict:
        if not principal.can_publish:
            raise PortalError(403, "publish_forbidden", "Publishing permission is required.")
        with self._write() as db:
            row = db.execute(
                """SELECT p.current_version_id, w.version_id, w.withdrawn_at
                   FROM publications p LEFT JOIN withdrawals w USING (publication_id)
                   WHERE p.publication_id=? AND p.tenant_id=? AND p.owner_actor_id=?""",
                (publication_id, principal.tenant_id, principal.actor_id),
            ).fetchone()
            if row is None:
                raise _not_found()
            current = row["current_version_id"]
            if (current or row["version_id"]) != expected:
                raise PortalError(409, "version_conflict", "The expected current release has changed.")
            when = row["withdrawn_at"]
            if current:
                when = datetime.now(timezone.utc).isoformat()
                db.execute("INSERT INTO withdrawals VALUES (?,?,?)", (publication_id, current, when))
                # All library and pinned reads require a current grant, including snapshot downloads.
                db.execute("UPDATE publications SET current_version_id=NULL WHERE publication_id=?", (publication_id,))
            return dict(publication_id=publication_id, version_id=expected, withdrawn_at=when)

    def list_visible(self, principal: Principal) -> list[dict]:
        with closing(self._connect()) as db:
            rows = db.execute(
                """SELECT r.*, json_extract(CAST(s.manifest AS TEXT), '$.title') AS title,
                          json_extract(CAST(s.manifest AS TEXT), '$.scope_label') AS scope_label,
                          json_extract(CAST(s.manifest AS TEXT), '$.as_of') AS as_of
                   FROM publications p
                   JOIN releases r ON r.version_id = p.current_version_id
                   JOIN view_grants g ON g.version_id = r.version_id AND g.actor_id = ?
                   JOIN snapshot_content s ON s.version_id = r.version_id
                   WHERE p.tenant_id = ?
                   ORDER BY r.released_at DESC, r.publication_id""",
                (principal.actor_id, principal.tenant_id),
            ).fetchall()
        return [
            {**_metadata(row), **{field: row[field] for field in ('title', 'scope_label', 'as_of')}}
            for row in rows
        ]

    def resolve(self, principal: Principal, publication_id: str, version_id: str | None = None) -> dict:
        # A pinned reader must hold both the selected and current release's View grant.
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            row = self._visible_release(db, principal, publication_id, version_id)
            snapshot = self._read_snapshot(db, row)
            if snapshot is None:
                if db.execute("SELECT 1 FROM report_packages WHERE version_id = ?", (row["version_id"],)).fetchone():
                    raise _not_found()
                raise sqlite3.DatabaseError("Released snapshot content is missing")
        return {**_metadata(row), "manifest": TableSnapshot.model_validate_json(snapshot).model_dump()}

    @staticmethod
    def _visible_release(
        db: sqlite3.Connection, principal: Principal, publication_id: str, version_id: str | None
    ) -> sqlite3.Row:
        row = db.execute(
            """SELECT r.*, p.current_version_id FROM publications p
                   JOIN releases r ON r.publication_id = p.publication_id
                       AND r.version_id = COALESCE(?, p.current_version_id)
                   JOIN view_grants selected ON selected.version_id = r.version_id AND selected.actor_id = ?
                   JOIN view_grants current ON current.version_id = p.current_version_id AND current.actor_id = ?
                   WHERE p.publication_id = ? AND p.tenant_id = ?""",
            (version_id, principal.actor_id, principal.actor_id, publication_id, principal.tenant_id),
        ).fetchone()
        if row is None:
            raise _not_found()
        return row

    @staticmethod
    def _report_metadata(row) -> dict:
        source_app = row["source_app"] or {
            "datahub": "devstream", "workspace": "devstream", "slipstream_export": "slipstream",
        }.get(row["legacy_source"], "portal")
        return {
            **_metadata(row),
            "title": row["title"],
            "scope_label": row["scope_label"],
            "as_of": row["as_of"],
            "source_app": source_app,
            "has_snapshot": bool(row["has_snapshot"]),
            "assets": loads(row["assets"]),
        }

    @staticmethod
    def _report_rows(db, where, args):
        return db.execute(
            """SELECT r.*,
                      coalesce(json_extract(CAST(rp.manifest AS TEXT), '$.title'),
                               json_extract(CAST(s.manifest AS TEXT), '$.title')) AS title,
                      coalesce(json_extract(CAST(rp.manifest AS TEXT), '$.scope_label'),
                               json_extract(CAST(s.manifest AS TEXT), '$.scope_label')) AS scope_label,
                      coalesce(json_extract(CAST(rp.manifest AS TEXT), '$.as_of'),
                               json_extract(CAST(s.manifest AS TEXT), '$.as_of')) AS as_of,
                      json_extract(CAST(rp.manifest AS TEXT), '$.source_app') AS source_app,
                      json_extract(CAST(s.manifest AS TEXT), '$.source.kind') AS legacy_source,
                      s.version_id IS NOT NULL AS has_snapshot,
                      (SELECT json_group_array(json(summary)) FROM report_assets a
                       WHERE a.version_id = r.version_id) AS assets
               FROM releases r
               LEFT JOIN report_packages rp ON rp.version_id = r.version_id
               LEFT JOIN snapshot_content s ON s.version_id = r.version_id
               """ + where + " ORDER BY r.released_at DESC, r.publication_id",
            args,
        )

    def list_reports(self, principal: Principal) -> list[dict]:
        with closing(self._connect()) as db:
            rows = self._report_rows(
                db,
                """JOIN publications p ON p.current_version_id = r.version_id
                   JOIN view_grants g ON g.version_id = r.version_id AND g.actor_id = ?
                   WHERE p.tenant_id = ?""",
                (principal.actor_id, principal.tenant_id),
            )
            return [self._report_metadata(row) for row in rows]

    def resolve_report(self, principal: Principal, publication_id: str, version_id: str | None) -> dict:
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            release = self._visible_release(db, principal, publication_id, version_id)
            version = release["version_id"]
            result = self._report_metadata(self._report_rows(db, "WHERE r.version_id = ?", (version,)).fetchone())
            result["current_version_id"] = release["current_version_id"]
            snapshot = self._read_snapshot(db, release)
            result["snapshot"] = (
                TableSnapshot.model_validate_json(snapshot).model_dump(exclude={"source"}) if snapshot else None
            )
            details = db.execute("SELECT asset_id, details FROM report_assets WHERE version_id = ?", (version,))
            details_by_id = {row["asset_id"]: loads(row["details"]) for row in details}
            for asset in result["assets"]:
                asset.update(details_by_id[asset["asset_id"]])
            return result

    def download_asset(
        self, principal: Principal, publication_id: str, version_id: str | None, asset_id: str
    ) -> tuple[dict, bytes]:
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            release = self._visible_release(db, principal, publication_id, version_id)
            asset = db.execute(
                "SELECT summary, content FROM report_assets WHERE version_id = ? AND asset_id = ?",
                (release["version_id"], asset_id),
            ).fetchone()
            if asset is None:
                raise _not_found()
            summary, content = loads(asset["summary"]), asset["content"]
            if len(content) != summary["byte_length"] or sha256(content).hexdigest() != summary["sha256"]:
                raise sqlite3.DatabaseError("Report asset integrity check failed")
            return summary, content
