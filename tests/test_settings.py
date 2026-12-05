from pathlib import Path

import pytest
from pydantic import ValidationError

from loreiq_core.settings import Settings, default_data_dir


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for name in ["HOST", "PORT", "OLLAMA_URL", "CHAT_MODEL", "DATA_DIR", "UI_DIR", "LOG_LEVEL"]:
        monkeypatch.delenv(f"LOREIQ_{name}", raising=False)


def test_defaults():
    settings = Settings(_env_file=None)

    assert settings.host == "127.0.0.1"
    assert settings.port == 8000
    assert settings.ollama_url == "http://localhost:11434"
    assert settings.chat_model == "gemma3:12b"
    assert settings.embed_model == "embeddinggemma"
    assert settings.num_ctx == 8192
    assert settings.data_dir == default_data_dir()
    assert settings.log_level == "info"


def test_default_data_dir_is_a_loreiq_folder():
    assert default_data_dir().name == "LoreIQ"


def test_environment_overrides_defaults(monkeypatch, tmp_path):
    monkeypatch.setenv("LOREIQ_HOST", "0.0.0.0")
    monkeypatch.setenv("LOREIQ_PORT", "9001")
    monkeypatch.setenv("LOREIQ_OLLAMA_URL", "http://example:11434")
    monkeypatch.setenv("LOREIQ_CHAT_MODEL", "fake-model")
    monkeypatch.setenv("LOREIQ_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LOREIQ_LOG_LEVEL", "debug")

    settings = Settings(_env_file=None)

    assert settings.host == "0.0.0.0"
    assert settings.port == 9001
    assert settings.ollama_url == "http://example:11434"
    assert settings.chat_model == "fake-model"
    assert settings.data_dir == Path(tmp_path)
    assert settings.log_level == "debug"


def test_env_file_is_read(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text("LOREIQ_CHAT_MODEL=from-env-file\n")

    assert Settings(_env_file=env_file).chat_model == "from-env-file"


@pytest.mark.parametrize("port", ["0", "65536", "not-a-port"])
def test_invalid_port_is_rejected(monkeypatch, port):
    monkeypatch.setenv("LOREIQ_PORT", port)

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_invalid_log_level_is_rejected(monkeypatch):
    monkeypatch.setenv("LOREIQ_LOG_LEVEL", "loud")

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_ui_dir_defaults_to_the_repos_web_build(monkeypatch):
    repo = Path(__file__).resolve().parents[1]

    assert Settings(_env_file=None).ui_dir == repo / "web" / "dist"


def test_ui_dir_can_be_overridden(monkeypatch, tmp_path):
    monkeypatch.setenv("LOREIQ_UI_DIR", str(tmp_path / "build"))

    assert Settings(_env_file=None).ui_dir == tmp_path / "build"


@pytest.mark.parametrize("size", ["1024", "200000", "lots"])
def test_a_context_window_out_of_range_is_rejected(monkeypatch, size):
    monkeypatch.setenv("LOREIQ_NUM_CTX", size)

    with pytest.raises(ValidationError):
        Settings(_env_file=None)
