from importlib.metadata import entry_points

from loreiq_core import __main__ as entry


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
