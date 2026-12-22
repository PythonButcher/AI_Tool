"""Offline backup and relocation for private, managed staging catalogs."""

import argparse
from contextlib import closing, contextmanager
from hashlib import file_digest
import json
from pathlib import Path
import shutil
import sqlite3

from pydantic import ValidationError

from backend.datastream_accounts import private_path, read_settings
from backend.datastream_admin import audit_path


ACCOUNTS = "staging-accounts.json"
TENANT = "tenant.txt"
DATABASES = ("catalog.db", "approvals.db", "releases.db")


@contextmanager
def exclusive(root):
    marker = root / ".in-use"
    try:
        with marker.open("x"):
            pass
    except FileExistsError:
        raise ValueError(f"{root} is in use. Stop staging and all writers first.") from None
    try:
        yield
    finally:
        marker.unlink()


def digest(path):
    with path.open("rb") as stream:
        return "sha256:" + file_digest(stream, "sha256").hexdigest()


def tenant_accounts(root, *, initialize=False):
    try:
        settings = read_settings(root / ACCOUNTS)
    except ValidationError:
        raise ValueError(f"Invalid {ACCOUNTS}. Check the private account configuration.") from None
    accounts = settings.test_accounts
    if not accounts or settings.datahub_tenants or any(
        item.tenant_id != accounts.tenant_id for item in settings.credentials
    ):
        raise ValueError("Use a dedicated staging account file and catalog for one tenant.")
    binding = root / TENANT
    if initialize and not binding.exists() and not any((root / name).exists() for name in DATABASES):
        with binding.open("x", encoding="utf-8") as stream:
            stream.write(accounts.tenant_id)
    if not binding.is_file() or binding.read_text(encoding="utf-8") != accounts.tenant_id:
        raise ValueError("This storage is not bound to the configured tenant. Use its original account file.")
    return accounts


def copy_database(source, target):
    with (closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src,
          closing(sqlite3.connect(target)) as dst):
        src.backup(dst)
        if dst.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError(f"Integrity check failed for {source.name}")


def transfer(source, destination, *, restore):
    source, destination = private_path(source), private_path(destination)
    if destination.is_relative_to(source) or source.is_relative_to(destination):
        raise ValueError("Choose separate source and destination directories.")
    if restore != (source / ".backup").is_file():
        raise ValueError("Back up staging storage and restore only a completed backup.")
    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    if any(destination.iterdir()):
        raise ValueError("Use a new or empty destination.")
    with exclusive(source), exclusive(destination):
        tenant_accounts(source)
        for name in DATABASES:
            copy_database(source / name, destination / name)
        if audit_path(source / ACCOUNTS).exists():
            copy_database(audit_path(source / ACCOUNTS), audit_path(destination / ACCOUNTS))
        managed = destination / "managed"
        managed.mkdir()
        with closing(sqlite3.connect(destination / "catalog.db")) as db, db:
            entries = db.execute("SELECT id, locator_kind, locator_json, content_fingerprint "
                                 "FROM datahub_datasets").fetchall()
            for identity, kind, locator, expected in entries:
                if kind != "managed_file":
                    raise ValueError(f"External dataset {identity} requires a separate storage plan.")
                key = json.loads(locator)["storage_key"]
                original = source / "managed" / key
                if (Path(key).name != key or not key.startswith("src_")
                        or original.resolve().parent != source / "managed"):
                    raise ValueError("Invalid managed locator.")
                copied = managed / key
                shutil.copyfile(original, copied)
                if digest(copied) != expected:
                    raise ValueError(f"Snapshot fingerprint mismatch for {identity}")
                if restore:
                    db.execute("UPDATE datahub_datasets SET path=? WHERE id=?", (str(copied), identity))
        shutil.copyfile(source / TENANT, destination / TENANT)
        if not restore:
            (destination / ".backup").touch()
        # Only a complete copy gets an account file.
        shutil.copyfile(source / ACCOUNTS, destination / ACCOUNTS)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("backup", "restore"))
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        transfer(args.source, args.destination, restore=args.action == "restore")
    except (OSError, ValueError, sqlite3.Error) as exc:
        parser.exit(1, f"{args.action} failed: {exc}\n")
