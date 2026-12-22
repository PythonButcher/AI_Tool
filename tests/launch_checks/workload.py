"""Opt-in synthetic load drill. No inherited database, no browser and no live providers."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, closing
from io import BytesIO
import os
from pathlib import Path
import platform
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic

from openpyxl import Workbook
import psutil

from .local_http import free_ports
from .support import Client, DATA, tenant_api


@contextmanager
def measure(label):
    process = psutil.Process()
    start = monotonic()
    stop = Event()
    peak = [process.memory_info().rss]

    def sample():
        while not stop.wait(.02):
            peak[0] = max(peak[0], process.memory_info().rss)

    thread = Thread(target=sample, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join()
        print(f"{label}: {monotonic()-start:.2f}s, Python peak RSS {peak[0]/2**20:.1f} MiB", flush=True)
    if peak[0] > 1536 * 2**20 or monotonic()-start > 60:
        raise RuntimeError("Stopped at drill ceiling. Do not scale up.")


def workbook(rows):
    stream = BytesIO()
    book = Workbook(write_only=True)
    sheet = book.create_sheet()
    sheet.append(["id", "value"])
    for index in range(rows):
        sheet.append([index, index % 100])
    book.save(stream)
    return stream.getvalue()


def inventory(catalog, managed):
    with closing(sqlite3.connect(catalog)) as db:
        ids = db.execute("SELECT id FROM datahub_datasets ORDER BY id").fetchall()
    return ids, set(managed.glob("*"))


def spreadsheets(root):
    with tenant_api(root) as (url, passwords), Client(url, passwords, "dev") as dev:
        baseline = dev.upload("baseline.csv", b"id,value\n1,42\n")
        saved = dev.save(baseline["workspace"], "Baseline")["dataset_id"]
        for count, status in [(50000, 200), (50001, 413)]:
            content = workbook(count)
            before = inventory(root / "catalog.db", root / "managed")
            with measure(f"XLSX {count} x 2, {len(content)} bytes, HTTP {status}"):
                reply = dev.call("POST", "/api/upload", status, files={"file": ("sample.xlsx", content)})
            if status == 200:
                assert len(reply.json()["full_data"]) == count
            else:
                assert reply.json()["code"] == "spreadsheet_limit"
                assert before == inventory(root / "catalog.db", root / "managed")
        assert dev.reopen(saved)["full_data"] == [{"id": 1, "value": 42}]
        assert dev.upload("next.xlsx", workbook(2))["full_data"][1]["value"] == 1

        def worker(index):
            with Client(url, passwords, "dev" if index % 2 == 0 else "user") as client:
                return client.call("GET", DATA + "/datasets", 200 if index % 2 == 0 else 403).status_code

        with measure("4 workers, 12 catalog requests"), ThreadPoolExecutor(max_workers=4) as pool:
            assert list(pool.map(worker, range(12))) == [200, 403] * 6
        assert dev.reopen(saved)["full_data"][0]["value"] == 42


def postgres(binaries, root):
    port, = free_ports(1)
    cluster = root / "cluster"
    control = [str(binaries / "pg_ctl"), "-D", str(cluster), "-w", "-t", "30"]
    subprocess.run([str(binaries / "initdb"), "-D", str(cluster), "-U", "pgfixture",
                    "-A", "trust", "-E", "UTF8", "--no-locale"], check=True, stdout=subprocess.DEVNULL)
    log = root / "postgres.log"
    options = f"-h 127.0.0.1 -p {port}" + ("" if os.name == "nt" else " -k ''")
    try:
        subprocess.run([*control, "-l", str(log), "-o", options, "start"], check=True)
    except subprocess.CalledProcessError:
        print(log.read_text(errors="replace")[-1500:])
        raise
    try:
        # Import only after assigning our own port so the fixture's skip guard applies.
        os.environ["AI_TOOL_DISPOSABLE_PG_PORT"] = str(port)
        import psycopg
        from backend.db import backend_db
        from tests.test_postgres_workspace import PostgresWorkspaceIntegrationTests as Fixture

        Fixture.setUpClass()
        test = Fixture()
        try:
            test.setUp()
            with closing(backend_db.get_db_connection()):
                pass
            with psycopg.connect(host="127.0.0.1", port=port, dbname=test.settings["dbname"],
                                  user="pgfixture", connect_timeout=5) as writer:
                writer.execute("INSERT INTO sales.unrelated SELECT generate_series(1,49999)")
                writer.commit()
                table = {"schema": "sales", "table": "unrelated"}
                payload = {"connection": test.settings, "name": "Load", "tables": [table], "primary": table}
                path = "/api/postgres/workspaces"

                def attempt(label, status):
                    before = inventory(test.app_storage / "catalog.sqlite", test.storage)
                    with measure(label):
                        result = test.request("POST", path, status, json=payload)
                    if status != 201:
                        assert before == inventory(test.app_storage / "catalog.sqlite", test.storage)
                    return result

                saved = attempt("PostgreSQL 50000 x 1, HTTP 201", 201)
                assert len(saved["full_data"]) == 50000
                print("Snapshot bytes", sum(item.stat().st_size for item in test.storage.rglob("*") if item.is_file()))
                writer.execute("INSERT INTO sales.unrelated VALUES (42)")
                writer.commit()
                assert attempt("PostgreSQL 50001 x 1, HTTP 422", 422)["error"]["code"] == "postgres_snapshot_limit"
                writer.execute("LOCK TABLE sales.unrelated IN ACCESS EXCLUSIVE MODE")
                assert attempt("PostgreSQL lock timeout, HTTP 502", 502)["error"]["code"] == "postgres_read_failed"
                writer.rollback()
                opened = test.request("POST", path + "/" + saved["workspace"]["workspace_id"] + "/open")
                assert opened["full_data"] == saved["full_data"]
                writer.execute("TRUNCATE sales.unrelated")
                writer.execute("INSERT INTO sales.unrelated VALUES (23)")
                writer.commit()
                assert attempt("PostgreSQL recovery, HTTP 201", 201)["full_data"] == [{"revenue": 23}]
        finally:
            test.doCleanups()
    finally:
        subprocess.run([*control, "-m", "fast", "stop"], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin", type=Path, help="initdb and pg_ctl directory for a fresh disposable cluster")
    args = parser.parse_args()
    print(platform.platform(), platform.python_version(), os.cpu_count(), "logical CPUs,",
          round(psutil.virtual_memory().total / 2**30, 1), "GiB RAM", flush=True)
    with TemporaryDirectory(prefix="ds-drill-") as folder:
        if args.pg_bin:
            postgres(args.pg_bin.resolve(), Path(folder))
        spreadsheets(Path(folder) / "tenant")
