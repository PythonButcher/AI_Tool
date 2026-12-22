"""Run Datastream without a console and open the Hub through Windows."""

import argparse
from contextlib import ExitStack, contextmanager
import ctypes
from ctypes import wintypes
from hashlib import sha256
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

from backend.datastream_local import (
    DEFAULT_CONTEXT_LEDGER, DEFAULT_PORTS, DEFAULT_SLIPSTREAM, HIDDEN_PROCESS, ROOT, default_data_path,
    launch, request_status, require_free, signed_out, slipstream_ready,
)


class DesktopSession:
    """Coordinate launcher ownership and startup through named Windows events."""

    def __init__(self, data: Path) -> None:
        suffix = sha256(os.path.normcase(str(data)).encode("utf-8")).hexdigest()
        self.name = rf"Local\Datastream-{suffix}"
        self.ready_name = rf"Local\Datastream-Ready-{suffix}"
        self.transition_name = rf"Local\Datastream-Transition-{suffix}"
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        signatures = {
            "CreateEventW": ([ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR], wintypes.HANDLE),
            "OpenEventW": ([wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR], wintypes.HANDLE),
            "SetEvent": ([wintypes.HANDLE], wintypes.BOOL),
            "ResetEvent": ([wintypes.HANDLE], wintypes.BOOL),
            "WaitForSingleObject": ([wintypes.HANDLE, wintypes.DWORD], wintypes.DWORD),
            "CloseHandle": ([wintypes.HANDLE], wintypes.BOOL),
        }
        for name, (arguments, result) in signatures.items():
            function = getattr(kernel, name)
            function.argtypes = arguments
            function.restype = result
        self.kernel = kernel

    @contextmanager
    def _exclusive_event(self, name: str):
        handle = self.kernel.CreateEventW(None, True, False, name)
        error = ctypes.get_last_error()
        if not handle:
            raise ctypes.WinError(error)
        try:
            yield None if error == 183 else lambda seconds: self._wait(handle, seconds)
        finally:
            self.kernel.CloseHandle(handle)

    def transition(self):
        return self._exclusive_event(self.transition_name)

    @contextmanager
    def own(self):
        with self._exclusive_event(self.name) as wait:
            if wait is None:
                yield None
                return
            ready_handle = self.kernel.CreateEventW(None, True, False, self.ready_name)
            error = ctypes.get_last_error()
            if not ready_handle:
                raise ctypes.WinError(error)
            try:
                if error == 183 and not self.kernel.ResetEvent(ready_handle):
                    raise ctypes.WinError(ctypes.get_last_error())
                yield wait
            finally:
                self.kernel.CloseHandle(ready_handle)

    def _wait(self, handle: int, seconds: float) -> bool:
        result = self.kernel.WaitForSingleObject(handle, int(seconds * 1000))
        if result not in (0, 258):  # WAIT_OBJECT_0 or WAIT_TIMEOUT
            raise ctypes.WinError(ctypes.get_last_error())
        return result == 0

    def _signal(self, name: str) -> None:
        handle = self.kernel.OpenEventW(0x0002, False, name)  # EVENT_MODIFY_STATE
        if not handle:
            error = ctypes.get_last_error()
            if error == 2:  # ERROR_FILE_NOT_FOUND
                return
            raise ctypes.WinError(error)
        try:
            if not self.kernel.SetEvent(handle):
                raise ctypes.WinError(ctypes.get_last_error())
        finally:
            self.kernel.CloseHandle(handle)

    def _event_state(self, name: str) -> bool | None:
        handle = self.kernel.OpenEventW(0x00100000, False, name)  # SYNCHRONIZE
        if not handle:
            error = ctypes.get_last_error()
            if error == 2:  # ERROR_FILE_NOT_FOUND
                return None
            raise ctypes.WinError(error)
        try:
            return self._wait(handle, 0)
        finally:
            self.kernel.CloseHandle(handle)

    def stop(self) -> None:
        # Cancel a pending replacement before signalling either generation.
        self._signal(self.transition_name)
        self.stop_current()

    def stop_current(self) -> None:
        self._signal(self.name)

    def mark_ready(self) -> None:
        self._signal(self.ready_name)

    def is_ready(self) -> bool | None:
        return self._event_state(self.ready_name)

    def is_active(self) -> bool:
        return self._event_state(self.name) is not None

    def is_stopping(self) -> bool:
        return self._event_state(self.name) is True


    @contextmanager
    def listen(self):
        handle = self.kernel.OpenEventW(0x00100000, False, self.name)  # SYNCHRONIZE
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            yield lambda seconds: self._wait(handle, seconds)
        finally:
            self.kernel.CloseHandle(handle)


def prepare_dependencies(python: Path, slipstream: Path, context_ledger: Path, output) -> Path:
    """Reuse working installations and prepare missing dependencies in their own checkout."""
    def run(args, cwd):
        return subprocess.run(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=output,
                              stderr=subprocess.STDOUT, creationflags=HIDDEN_PROCESS,
                              timeout=600, check=False).returncode

    def install(args, cwd, component):
        if run(args, cwd):
            raise RuntimeError(f"Could not set up {component}. See setup.log.")

    if not (slipstream / "slipstream-app/vite.config.js").is_file():
        raise RuntimeError(f"Slipstream was not found at {slipstream}.")
    if not (context_ledger / "backend/context_ledger/fixture_server.py").is_file():
        raise RuntimeError(f"Context Ledger was not found at {context_ledger}. Pass --context-ledger with the installed checkout.")
    if not shutil.which("node"):
        raise RuntimeError("Datastream could not find Node.js on this computer.")
    if run([str(python), "-c", "import backend.app, backend.datastream_accounts"], ROOT):
        venv = ROOT / ".venv"
        local_python = venv / "Scripts/python.exe"
        if not local_python.is_file():
            install([str(python), "-m", "venv", str(venv)], ROOT, "the Datastream Python environment")
        python = local_python
        install([str(python), "-m", "pip", "install", "-r", "requirements.txt"], ROOT, "Datastream Python dependencies")

    slip_backend = slipstream / "backend"
    slip_python = slip_backend / ".venv/Scripts/python.exe"
    if not slipstream_ready() and (
        not slip_python.is_file() or run([str(slip_python), "-c", "import uvicorn, psycopg, pymupdf"], slip_backend)
    ):
        if not slip_python.is_file():
            install([str(python), "-m", "venv", ".venv"], slip_backend, "the Slipstream Python environment")
        install([str(slip_python), "-m", "pip", "install", "-r", "requirements-lock.txt"], slip_backend,
                "Slipstream Python dependencies")

    apps = {
        ROOT / "frontend/frontend": "react-scripts/scripts/start.js",
        ROOT / "publishing_portal": "vite/bin/vite.js",
        slipstream / "slipstream-app": "vite/bin/vite.js",
    }
    for app, entrypoint in apps.items():
        if not (app / "node_modules" / entrypoint).is_file():
            npm = shutil.which("npm.cmd")
            if not npm:
                raise RuntimeError("Datastream could not find npm on this computer.")
            install([npm, "ci", "--no-audit", "--no-fund"], app, f"{app.name} dependencies")

    ledger_python = context_ledger / "backend/.venv/Scripts/python.exe"
    if not ledger_python.is_file() or run([str(ledger_python), "-c", "import uvicorn, fastapi, psycopg"], context_ledger):
        uv = shutil.which("uv")
        if not uv:
            raise RuntimeError("Install uv to set up the Context Ledger API.")
        install([uv, "sync", "--project", "backend", "--locked"], context_ledger, "Context Ledger API dependencies")
    if not (context_ledger / "frontend/node_modules/vite/bin/vite.js").is_file():
        pnpm = shutil.which("pnpm.cmd")
        if not pnpm:
            raise RuntimeError("Install pnpm to set up the Context Ledger frontend.")
        install([pnpm, "--dir", "frontend", "install", "--frozen-lockfile"], context_ledger,
                "Context Ledger frontend dependencies")
    return python


def prepare_accounts(data: Path) -> Path:
    from backend.datastream_accounts import provision_test_accounts, upgrade_test_accounts

    settings = data / "test-accounts.json"
    if settings.is_file():
        upgrade_test_accounts(settings)
        return settings
    credentials = data / "test-account-passwords.txt"
    with TemporaryDirectory(prefix="accounts-", dir=data) as staging:
        staged = Path(staging)
        staged_settings = staged / settings.name
        staged_credentials = staged / credentials.name
        passwords = provision_test_accounts(staged_settings)
        staged_credentials.write_text("".join(f"{name}: {password}\n" for name, password in passwords.items()),
                                      encoding="utf-8")
        staged_credentials.rename(credentials)
        try:
            staged_settings.rename(settings)
        except OSError:
            credentials.unlink()
            raise
    return settings


def open_hub(url: str) -> None:
    os.startfile(url)
    print(f"Opened Datastream Hub at {url}.", flush=True)


def hub_ready(port: int = DEFAULT_PORTS["hub"]) -> bool:
    hub = f"http://127.0.0.1:{port}"
    return request_status(hub + "/")[0] == 200 and signed_out(hub)


def wait_for_released_ports(cancelled) -> bool:
    deadline = time.monotonic() + 15
    while not cancelled(0):
        try:
            for name, port in DEFAULT_PORTS.items():
                require_free(port, name)
            if not slipstream_ready():
                require_free(8000, "Slipstream API")
            return True
        except RuntimeError:
            if time.monotonic() >= deadline:
                raise
            cancelled(0.1)
    return False


def refresh_session(session: DesktopSession, data: Path, python: Path, slipstream: Path, context_ledger: Path) -> int:
    with ExitStack() as ownership:
        with session.transition() as cancelled:
            if cancelled is None:
                return 0
            if session.is_active():
                ready = session.is_ready()
                if not session.is_stopping() and not (hub_ready() if ready is None else ready):
                    return 0
                session.stop_current()
                deadline = time.monotonic() + 45
                while session.is_active():
                    if cancelled(0.1):
                        return 0
                    if time.monotonic() >= deadline:
                        raise RuntimeError("The previous Datastream session did not finish stopping.")
                if not wait_for_released_ports(cancelled):
                    return 0

            wait_for_stop = ownership.enter_context(session.own())
            if wait_for_stop is None or cancelled(0) or wait_for_stop(0):
                return 0
            logs = data / "logs"
            logs.mkdir(parents=True, exist_ok=True)
            output = ownership.enter_context((logs / "setup.log").open("w", encoding="utf-8"))
            python = prepare_dependencies(python, slipstream, context_ledger, output)
            if wait_for_stop(0):
                return 0
            worker = [str(python), "-m", "backend.datastream_desktop", "--worker",
                      "--data", str(data), "--slipstream", str(slipstream), "--context-ledger", str(context_ledger)]
            process = subprocess.Popen(worker, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=output,
                                       stderr=subprocess.STDOUT, creationflags=HIDDEN_PROCESS)
            # Hold the transition through startup, but retain session ownership until cleanup ends.
            while process.poll() is None and not session.is_ready():
                time.sleep(0.1)
        return process.wait()


def main() -> int:
    if os.name != "nt":
        raise SystemExit("This launcher requires Windows.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path)
    parser.add_argument("--slipstream", type=Path)
    parser.add_argument("--context-ledger", type=Path)
    parser.add_argument("--stop", action="store_true", help="stop Datastream services started by this launcher")
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    options = parser.parse_args()
    data = (options.data or default_data_path()).resolve()
    try:
        session = DesktopSession(data)
        if options.stop:
            session.stop()
            return 0
        if data.is_relative_to(ROOT):
            raise ValueError("Keep Datastream account settings outside the repository.")
        python = Path(sys.executable).with_name("python.exe")
        options.slipstream = (options.slipstream or DEFAULT_SLIPSTREAM).resolve()
        options.context_ledger = (options.context_ledger or DEFAULT_CONTEXT_LEDGER).resolve()
        if options.worker:
            with session.listen() as wait_for_stop:
                if wait_for_stop(0):
                    return 0
                settings = prepare_accounts(data)
                for name, port in DEFAULT_PORTS.items():
                    setattr(options, f"{name}_port", port)
                options.skip_slipstream = False
                cli = [str(python), "-m", "backend.publishing_portal", "--settings", str(settings)]

                def ready(url: str) -> None:
                    if not wait_for_stop(0):
                        open_hub(url)
                        session.mark_ready()

                launch(options, data, cli, require_companions=True, on_ready=ready,
                       wait_for_stop=wait_for_stop)
            return 0
        return refresh_session(session, data, python, options.slipstream, options.context_ledger)
    except Exception as exc:
        message = f"{exc}\n\nService logs: {data / 'logs'}"
        if sys.stderr is not None:
            print(message, file=sys.stderr, flush=True)
        ctypes.windll.user32.MessageBoxW(None, message, "Datastream", 0x00040010)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
