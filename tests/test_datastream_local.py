from argparse import Namespace
from io import StringIO
import json
import os
import subprocess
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
                        **{f"{name}_port": port for name, port in local.DEFAULT_PORTS.items()})
    return options, tmp_path, start, stop


@pytest.mark.parametrize("reuse_backend", [False, True])
def test_hub_opens_once_after_all_services_are_ready(stack, monkeypatch, reuse_backend):
    options, data, start, stop = stack
    ready_urls = set()
    slipstream_home = f"http://localhost:{options.slipstream_port}/"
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
        return 200, ""

    def open_hub(url):
        assert url == f"http://localhost:{options.hub_port}"
        assert {slipstream_home, local.SLIPSTREAM_HEALTH, url + "/",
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
    assert start.call_count == (5 if reuse_backend else 6)
    assert stop.call_count == start.call_count
    assert all(call.kwargs["creationflags"] == getattr(subprocess, "CREATE_NO_WINDOW", 0)
               for call in start.call_args_list)


def test_companion_failure_cleans_up_and_keeps_the_hub_closed(stack, monkeypatch):
    options, data, start, stop = stack
    monkeypatch.setattr(local, "request_status", lambda _: (0, ""))
    processes = [Mock(poll=Mock(return_value=None)) for _ in range(6)]
    processes[1].poll.return_value = 1
    start.side_effect = processes
    browser = Mock()

    with pytest.raises(RuntimeError, match="publishing stopped"):
        local.launch(options, data, ["python"], require_companions=True, on_ready=browser)

    browser.assert_not_called()
    assert [call.args[0] for call in stop.call_args_list] == processes[::-1]


def test_required_slipstream_checkout_is_checked_before_start(stack):
    options, data, start, _ = stack
    options.slipstream = data / "missing checkout"

    with pytest.raises(RuntimeError, match="Slipstream was not found"):
        local.launch(options, data, ["python"], require_companions=True)

    start.assert_not_called()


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
    (slipstream / "slipstream-app").mkdir(parents=True)
    (slipstream / "slipstream-app/vite.config.js").touch()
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
    assert desktop.prepare_dependencies(python, slipstream, StringIO()) == environment
    commands = [(call.args[0], call.kwargs["cwd"]) for call in run.call_args_list]
    assert ([str(python), "-m", "venv", str(root / ".venv")], root) in commands
    assert ([str(environment), "-m", "pip", "install", "-r", "requirements.txt"], root) in commands
    assert ([str(slip_python), "-m", "pip", "install", "-r", "requirements-lock.txt"], slipstream / "backend") in commands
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
def test_repeat_launch_reopens_ready_hub_but_skips_startup_and_shutdown(tmp_path, monkeypatch):
    session = DesktopSession(tmp_path)
    opened = []
    monkeypatch.setattr(desktop, "open_hub", opened.append)
    monkeypatch.setattr(desktop, "hub_ready", lambda port=3000: False)

    with session.own() as wait:
        assert wait is not None
        assert desktop.reopen_running_hub(session) is False
        assert opened == []

        session.mark_ready()
        assert desktop.reopen_running_hub(session) is True
        assert opened == [f"http://localhost:{local.DEFAULT_PORTS['hub']}"]

        session.stop()
        assert desktop.reopen_running_hub(session) is False
        assert len(opened) == 1


def test_repeat_launch_falls_back_to_hub_probe_for_legacy_sessions(monkeypatch):
    opened = []
    monkeypatch.setattr(desktop, "open_hub", opened.append)
    monkeypatch.setattr(desktop, "hub_ready", lambda port=3000: True)
    legacy = SimpleNamespace(is_stopping=lambda: False, is_ready=lambda: None)

    assert desktop.reopen_running_hub(legacy) is True
    assert opened == [f"http://localhost:{local.DEFAULT_PORTS['hub']}"]
