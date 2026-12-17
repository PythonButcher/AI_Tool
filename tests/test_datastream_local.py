from argparse import Namespace
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
import json
import os
import subprocess
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from backend import datastream_local as local
from backend import datastream_desktop as desktop
from backend.datastream_accounts import hub_request
from backend.datastream_desktop import DesktopSession, prepare_accounts


@pytest.fixture
def stack(tmp_path, monkeypatch):
    for file in (
        "frontend/frontend/node_modules/react-scripts/scripts/start.js",
        "publishing_portal/node_modules/vite/bin/vite.js",
        "slipstream/slipstream-app/vite.config.js",
        "slipstream/slipstream-app/node_modules/vite/bin/vite.js",
        "slipstream/backend/.venv/Scripts/python.exe",
        "Context Ledger/backend/context_ledger/fixture_server.py",
        "Context Ledger/backend/.venv/Scripts/python.exe",
        "Context Ledger/frontend/node_modules/vite/bin/vite.js",
    ):
        path = tmp_path / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()

    monkeypatch.setattr(local, "ROOT", tmp_path)
    monkeypatch.setattr(local.shutil, "which", lambda _: "node")
    monkeypatch.setattr(local, "require_free", Mock())
    start = Mock(side_effect=lambda *args, **kwargs: Mock(poll=Mock(return_value=None)))
    stop = Mock()
    monkeypatch.setattr(local.subprocess, "Popen", start)
    monkeypatch.setattr(local, "stop", stop)
    options = Namespace(slipstream=tmp_path / "slipstream", skip_slipstream=False,
                        context_ledger=tmp_path / "Context Ledger",
                        **{f"{name}_port": port for name, port in local.DEFAULT_PORTS.items()})
    return options, tmp_path, start, stop


@pytest.mark.parametrize("reuse_backend", [False, True])
def test_hub_opens_once_after_all_services_are_ready(stack, monkeypatch, reuse_backend):
    options, data, start, stop = stack
    ready_urls = set()
    slipstream_home = f"http://localhost:{options.slipstream_port}/"
    ledger = f"http://127.0.0.1:{options.context_ledger_port}"
    ledger_api = f"http://127.0.0.1:{options.context_ledger_api_port}"
    ledger_workspaces = "/api/app/workspaces"
    slipstream_checks = 0
    health_checks = 0

    def request(url):
        nonlocal slipstream_checks, health_checks
        if url == local.SLIPSTREAM_HEALTH:
            health_checks += 1
            if health_checks == 1 and not reuse_backend:
                return 0, ""
            ready_urls.add(url)
            return 200, '{"app":"Slipstream","status":"ok"}'
        if url == slipstream_home:
            slipstream_checks += 1
            if slipstream_checks == 1:
                return 0, ""
        ready_urls.add(url)
        if url.endswith(local.SESSION):
            return 401, '{"code":"authentication_required"}'
        if url.endswith(ledger_workspaces):
            return 401, '{"error":{"code":"authentication_required"}}'
        return 200, ""

    def open_hub(url):
        assert url == f"http://localhost:{options.hub_port}"
        assert {slipstream_home, local.SLIPSTREAM_HEALTH, url + "/", ledger + "/",
                ledger + ledger_workspaces, ledger_api + ledger_workspaces,
                f"http://localhost:{options.portal_port}/",
                f"http://127.0.0.1:{options.publishing_port}{local.SESSION}",
                f"http://127.0.0.1:{options.devstream_port}/"} <= ready_urls
        assert slipstream_checks == 2
        assert health_checks >= 2

    monkeypatch.setattr(local, "request_status", request)
    browser = Mock(side_effect=open_hub)
    local.launch(options, data, ["python"], require_companions=True,
                 on_ready=browser, wait_for_stop=lambda _: browser.called)

    browser.assert_called_once()
    assert start.call_count == (7 if reuse_backend else 8)
    assert stop.call_count == start.call_count
    assert all(call.kwargs["creationflags"] == getattr(subprocess, "CREATE_NO_WINDOW", 0)
               for call in start.call_args_list)
    hub, *_, api, frontend = start.call_args_list
    assert hub.kwargs["env"]["REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT"] == str(options.context_ledger_port)
    assert "context_ledger.fixture_server:app" in api.args[0]
    assert api.kwargs["env"]["CONTEXT_LEDGER_DATABASE_URL"] == ""
    assert api.kwargs["cwd"] == options.context_ledger
    assert frontend.kwargs["cwd"] == options.context_ledger / "frontend"
    assert frontend.kwargs["env"]["CONTEXT_LEDGER_API_PROXY_TARGET"] == ledger_api


def test_companion_failure_cleans_up_and_keeps_the_hub_closed(stack, monkeypatch):
    options, data, start, stop = stack
    monkeypatch.setattr(local, "request_status", lambda _: (0, ""))
    processes = [Mock(poll=Mock(return_value=None)) for _ in range(8)]
    processes[-2].poll.return_value = 1
    start.side_effect = processes
    browser = Mock()

    with pytest.raises(RuntimeError, match="context-ledger-api stopped"):
        local.launch(options, data, ["python"], require_companions=True, on_ready=browser)

    browser.assert_not_called()
    assert [call.args[0] for call in stop.call_args_list] == processes[::-1]


def test_required_slipstream_checkout_is_checked_before_start(stack):
    options, data, start, _ = stack
    options.slipstream = data / "missing checkout"

    with pytest.raises(RuntimeError, match="Slipstream was not found"):
        local.launch(options, data, ["python"], require_companions=True)

    start.assert_not_called()


def test_required_context_ledger_checkout_is_checked_before_start(stack):
    options, data, start, _ = stack
    options.context_ledger = data / "missing checkout"

    with pytest.raises(RuntimeError, match="Context Ledger was not found"):
        local.launch(options, data, ["python"], require_companions=True)

    start.assert_not_called()


def test_hub_only_omits_context_ledger_services_and_link(stack, monkeypatch):
    options, data, start, _ = stack
    options.hub_only = True
    monkeypatch.setattr(local, "request_status", lambda url: (
        (401, '{"code":"authentication_required"}') if url.endswith(local.SESSION) else (200, "")
    ))
    ready = Mock()
    local.launch(options, data, ["python"], on_ready=ready, wait_for_stop=lambda _: ready.called)

    ready.assert_called_once()
    start.assert_called_once()
    assert start.call_args.kwargs["env"]["REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT"] == ""


def test_first_launch_prepares_working_accounts_and_repeat_launch_preserves_them(tmp_path):
    settings = prepare_accounts(tmp_path)
    credentials = tmp_path / "test-account-passwords.txt"
    saved_settings = settings.read_bytes()
    saved_credentials = credentials.read_text(encoding="utf-8")

    for line in saved_credentials.splitlines():
        username, password = line.split(": ", 1)
        response = hub_request(settings, {
            "method": "POST",
            "headers": {"Content-Type": "application/json", "X-Datastream-Test-Login": "1"},
            "body": json.dumps({"username": username, "password": password}),
        })
        assert response["status"] == 200

    assert prepare_accounts(tmp_path) == settings
    assert settings.read_bytes() == saved_settings
    assert credentials.read_text(encoding="utf-8") == saved_credentials


def test_bootstrap_installs_missing_dependencies_in_their_checkouts(tmp_path, monkeypatch):
    root = tmp_path / "datastream"
    slipstream = tmp_path / "slipstream"
    context_ledger = tmp_path / "Context Ledger"
    (slipstream / "slipstream-app").mkdir(parents=True)
    (slipstream / "slipstream-app/vite.config.js").touch()
    ledger_entry = context_ledger / "backend/context_ledger/fixture_server.py"
    ledger_entry.parent.mkdir(parents=True)
    ledger_entry.touch()
    python = tmp_path / "python.exe"
    environment = root / ".venv/Scripts/python.exe"
    slip_python = slipstream / "backend/.venv/Scripts/python.exe"
    monkeypatch.setattr(desktop, "ROOT", root)
    monkeypatch.setattr(desktop.shutil, "which", lambda name: name)
    monkeypatch.setattr(desktop, "slipstream_ready", lambda: False)

    def setup(args, **kwargs):
        return SimpleNamespace(returncode=int(args[0] == str(python) and args[1] == "-c"))

    run = Mock(side_effect=setup)
    monkeypatch.setattr(desktop.subprocess, "run", run)
    assert desktop.prepare_dependencies(python, slipstream, context_ledger, StringIO()) == environment
    commands = [(call.args[0], call.kwargs["cwd"]) for call in run.call_args_list]
    assert ([str(python), "-m", "venv", str(root / ".venv")], root) in commands
    assert ([str(environment), "-m", "pip", "install", "-r", "requirements.txt"], root) in commands
    assert ([str(slip_python), "-m", "pip", "install", "-r", "requirements-lock.txt"], slipstream / "backend") in commands
    assert (["uv", "sync", "--project", "backend", "--locked"], context_ledger) in commands
    assert (["pnpm.cmd", "--dir", "frontend", "install", "--frozen-lockfile"], context_ledger) in commands
    assert {cwd for args, cwd in commands if args[0] == "npm.cmd"} == {
        root / "frontend/frontend", root / "publishing_portal", slipstream / "slipstream-app",
    }


@pytest.mark.skipif(os.name != "nt", reason="Windows named events")
def test_desktop_session_only_starts_once_and_can_be_signaled(tmp_path):
    session = DesktopSession(tmp_path)
    other = DesktopSession(tmp_path / "another installation")
    session.stop()
    assert session.is_ready() is None
    with session.own() as wait, session.own() as duplicate, other.own() as other_wait:
        assert duplicate is None
        assert not wait(0)
        assert session.is_ready() is False
        assert not session.is_stopping()
        session.mark_ready()
        assert session.is_ready() is True
        assert other.is_ready() is False
        with session.listen() as worker_wait:
            session.stop()
            assert session.is_stopping()
            assert worker_wait(0)
            assert wait(0)
        assert not other_wait(0)
    assert session.is_ready() is None
    with session.own() as wait:
        assert not wait(0)
        assert session.is_ready() is False


@pytest.mark.skipif(os.name != "nt", reason="Windows named events")
def test_relaunch_waits_for_previous_owner_and_ignores_duplicate_clicks(tmp_path, monkeypatch):
    session = DesktopSession(tmp_path)
    new_worker_started = Event()
    python = tmp_path / "python.exe"
    args = (session, tmp_path, python, tmp_path / "slipstream", tmp_path / "Context Ledger")
    prepare = Mock(return_value=python)

    def released_ports(_):
        assert not session.is_active()
        prepare.assert_not_called()
        return True

    def start(*args, **kwargs):
        assert kwargs["cwd"] == desktop.ROOT
        assert session.is_active() and session.is_ready() is False
        new_worker_started.set()
        return Mock(poll=lambda: None, wait=lambda: 0)

    monkeypatch.setattr(desktop, "wait_for_released_ports", released_ports)
    monkeypatch.setattr(desktop, "prepare_dependencies", prepare)
    worker = Mock(side_effect=start)
    monkeypatch.setattr(desktop.subprocess, "Popen", worker)

    with ThreadPoolExecutor(max_workers=1) as executor:
        with session.own() as old_wait:
            assert desktop.refresh_session(*args) == 0
            assert not old_wait(0)
            session.mark_ready()
            replacement = executor.submit(desktop.refresh_session, *args)
            assert old_wait(3)
            assert desktop.refresh_session(*args) == 0
            prepare.assert_not_called()
        try:
            assert new_worker_started.wait(3)
            assert desktop.refresh_session(*args) == 0
            assert not session.is_stopping()
        finally:
            session.mark_ready()
        assert replacement.result(timeout=3) == 0
    worker.assert_called_once()
    prepare.assert_called_once()


@pytest.mark.skipif(os.name != "nt", reason="Windows named events")
def test_stop_cancels_pending_replacement(tmp_path, monkeypatch):
    session = DesktopSession(tmp_path)
    prepare = Mock()
    monkeypatch.setattr(desktop, "prepare_dependencies", prepare)
    with ThreadPoolExecutor(max_workers=1) as executor, session.own() as old_wait:
        session.mark_ready()
        replacement = executor.submit(desktop.refresh_session, session, tmp_path, tmp_path / "python", tmp_path, tmp_path)
        assert old_wait(3)
        session.stop()
        assert replacement.result(timeout=3) == 0
    prepare.assert_not_called()


def test_relaunch_waits_for_port_release_and_reuses_standalone_slipstream(monkeypatch):
    hub_port = local.DEFAULT_PORTS["hub"]
    free = Mock(side_effect=[RuntimeError("old Hub still listening"), *[None] * len(local.DEFAULT_PORTS)])
    monkeypatch.setattr(desktop, "require_free", free)
    monkeypatch.setattr(desktop, "slipstream_ready", lambda: True)
    assert desktop.wait_for_released_ports(Mock(return_value=False))
    assert [call.args[0] for call in free.call_args_list] == [hub_port, *local.DEFAULT_PORTS.values()]
