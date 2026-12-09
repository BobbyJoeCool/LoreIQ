"""The loreiq command: uvicorn's host and port, LAN access, and refusing a port already in use."""

import socket
from importlib.metadata import entry_points

import pytest

from loreiq_core import __main__ as entry


@pytest.fixture(autouse=True)
def free_port(request, monkeypatch):
    """Each test's port is free, whatever runs on this machine, unless it opts out."""
    if "real_port_check" not in request.keywords:
        monkeypatch.setattr(entry, "port_in_use", lambda host, port: False)


def listening(host: str = "127.0.0.1") -> socket.socket:
    server = socket.socket()
    server.bind((host, 0))
    server.listen()
    return server


def test_main_starts_uvicorn_with_settings(monkeypatch):
    calls = {}

    def fake_run(*args, **kwargs):
        calls.update(kwargs, app=args)

    monkeypatch.setattr(entry.uvicorn, "run", fake_run)
    monkeypatch.setenv("LOREIQ_HOST", "127.0.0.2")
    monkeypatch.setenv("LOREIQ_PORT", "9123")
    monkeypatch.setenv("LOREIQ_LOG_LEVEL", "warning")

    entry.main([])

    assert calls["app"] == ("loreiq_core.app:create_app",)
    assert calls["factory"] is True
    assert calls["host"] == "127.0.0.2"
    assert calls["port"] == 9123
    assert calls["log_level"] == "warning"


def test_lan_listens_on_the_home_network_and_tells_the_app(monkeypatch, capsys):
    calls = {}
    monkeypatch.setattr(entry.uvicorn, "run", lambda *args, **kwargs: calls.update(kwargs))
    # Set through monkeypatch, so the variable main() overwrites is put back after.
    monkeypatch.setenv("LOREIQ_HOST", "127.0.0.1")

    entry.main(["--lan"])

    assert calls["host"] == "0.0.0.0"
    # The app builds its own Settings, so the flag must reach it too.
    assert entry.os.environ["LOREIQ_HOST"] == "0.0.0.0"
    assert "LAN access is on" in capsys.readouterr().out


def test_without_lan_only_this_mac_can_connect(monkeypatch, capsys):
    calls = {}
    monkeypatch.setattr(entry.uvicorn, "run", lambda *args, **kwargs: calls.update(kwargs))
    monkeypatch.delenv("LOREIQ_HOST", raising=False)

    entry.main([])

    assert calls["host"] == "127.0.0.1"
    assert "LAN access" not in capsys.readouterr().out


def test_the_loreiq_command_runs_main():
    (script,) = entry_points(group="console_scripts", name="loreiq")

    assert script.load() is entry.main


@pytest.mark.real_port_check
@pytest.mark.parametrize("lan", [False, True])
def test_it_wont_start_beside_another_loreiq_on_its_port(monkeypatch, capsys, lan):
    started = []
    monkeypatch.setattr(entry.uvicorn, "run", lambda *args, **kwargs: started.append(kwargs))
    monkeypatch.delenv("LOREIQ_HOST", raising=False)
    with listening() as other:
        port = other.getsockname()[1]
        monkeypatch.setenv("LOREIQ_PORT", str(port))

        with pytest.raises(SystemExit) as stopped:
            entry.main(["--lan"] if lan else [])

    assert stopped.value.code == 1
    assert started == []
    error = capsys.readouterr().err
    assert f"port {port} is already in use, most likely by another LoreIQ" in error
    assert "LOREIQ_PORT" in error


@pytest.mark.real_port_check
def test_a_listener_on_every_interface_counts(monkeypatch):
    with listening("0.0.0.0") as other:
        assert entry.port_in_use("127.0.0.1", other.getsockname()[1])


@pytest.mark.real_port_check
def test_a_free_port_starts(monkeypatch):
    with listening() as probe:
        port = probe.getsockname()[1]
    # Closed: nothing answers there now.
    assert not entry.port_in_use("127.0.0.1", port)
    assert not entry.port_in_use("0.0.0.0", port)
