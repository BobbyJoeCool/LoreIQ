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

    entry.main()

    assert calls["app"] == ("loreiq_core.app:create_app",)
    assert calls["factory"] is True
    assert calls["host"] == "127.0.0.2"
    assert calls["port"] == 9123
    assert calls["log_level"] == "warning"


def test_the_loreiq_command_runs_main():
    (script,) = entry_points(group="console_scripts", name="loreiq")

    assert script.load() is entry.main
