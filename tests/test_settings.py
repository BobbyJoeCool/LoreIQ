"""Settings: the defaults, environment variables and .env, and refusing invalid values."""

from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from loreiq_core.settings import Settings, default_data_dir


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for name in [
        *["HOST", "PORT", "OLLAMA_URL", "DATA_DIR", "UI_DIR", "LOG_LEVEL"],
        *["PREP_MODEL", "LIVE_MODEL", "PREP_KEEP_ALIVE", "LIVE_KEEP_ALIVE"],
        *["PREP_NUM_CTX", "LIVE_NUM_CTX"],
    ]:
        monkeypatch.delenv(f"LOREIQ_{name}", raising=False)
    for name in ["HAILIQ_BASE_URL", "HAILIQ_KEY"]:
        monkeypatch.delenv(name, raising=False)


def test_defaults():
    settings = Settings(_env_file=None)

    assert settings.host == "127.0.0.1"
    assert settings.port == 8000
    assert settings.ollama_url == "http://localhost:11434"
    assert settings.prep_model == "gemma3:12b"
    assert settings.live_model == "phi4-mini"
    assert settings.prep_keep_alive == "5m"
    assert settings.live_keep_alive == "30m"
    assert settings.embed_model == "embeddinggemma"
    assert settings.prep_num_ctx == 8192
    assert settings.live_num_ctx == 4096
    assert settings.data_dir == default_data_dir()
    assert settings.log_level == "info"
    assert settings.hailiq_url is None
    assert settings.hailiq_key is None
    assert not settings.hailiq_ready


def test_default_data_dir_is_a_loreiq_folder():
    assert default_data_dir().name == "LoreIQ"


def test_environment_overrides_defaults(monkeypatch, tmp_path):
    monkeypatch.setenv("LOREIQ_HOST", "0.0.0.0")
    monkeypatch.setenv("LOREIQ_PORT", "9001")
    monkeypatch.setenv("LOREIQ_OLLAMA_URL", "http://example:11434")
    monkeypatch.setenv("LOREIQ_PREP_MODEL", "fake-model")
    monkeypatch.setenv("LOREIQ_LIVE_MODEL", "fake-small")
    monkeypatch.setenv("LOREIQ_LIVE_KEEP_ALIVE", "1h")
    monkeypatch.setenv("LOREIQ_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LOREIQ_LOG_LEVEL", "debug")

    settings = Settings(_env_file=None)

    assert settings.host == "0.0.0.0"
    assert settings.port == 9001
    assert settings.ollama_url == "http://example:11434"
    assert settings.prep_model == "fake-model"
    assert settings.live_model == "fake-small"
    assert settings.live_keep_alive == "1h"
    assert settings.data_dir == Path(tmp_path)
    assert settings.log_level == "debug"


def test_env_file_is_read(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text("LOREIQ_LIVE_MODEL=from-env-file\n")

    assert Settings(_env_file=env_file).live_model == "from-env-file"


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


@pytest.mark.parametrize("mode", ["PREP", "LIVE"])
@pytest.mark.parametrize("size", ["1024", "200000", "lots"])
def test_a_context_window_out_of_range_is_rejected(monkeypatch, mode, size):
    monkeypatch.setenv(f"LOREIQ_{mode}_NUM_CTX", size)

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize("value", ["10m", "forever", "-1", "0"])
def test_a_keep_alive_that_isnt_offered_is_rejected(monkeypatch, value):
    monkeypatch.setenv("LOREIQ_LIVE_KEEP_ALIVE", value)

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_hailiq_is_ready_once_its_address_and_key_are_set(monkeypatch):
    """Both variables are read by their own names, without the LOREIQ_ prefix."""
    monkeypatch.setenv("HAILIQ_BASE_URL", "http://voyager:8080/v1")
    monkeypatch.setenv("HAILIQ_KEY", " hq-secret ")

    settings = Settings(_env_file=None)

    assert settings.hailiq_ready
    assert settings.hailiq_url == "http://voyager:8080/v1"
    assert settings.hailiq_key == SecretStr("hq-secret")


def test_hailiq_is_read_from_the_env_file(tmp_path):
    """The .env file sets HailIQ up too."""
    env_file = tmp_path / ".env"
    env_file.write_text("HAILIQ_BASE_URL=http://voyager:8080/v1\nHAILIQ_KEY=hq-secret\n")

    assert Settings(_env_file=env_file).hailiq_ready


@pytest.mark.parametrize("missing", ["HAILIQ_BASE_URL", "HAILIQ_KEY"])
@pytest.mark.parametrize("blank", [None, "", "  "])
def test_hailiq_with_half_its_settings_is_not_ready(monkeypatch, missing, blank):
    """A variable that's missing or left blank keeps HailIQ off."""
    monkeypatch.setenv("HAILIQ_BASE_URL", "http://voyager:8080")
    monkeypatch.setenv("HAILIQ_KEY", "hq-secret")
    if blank is None:
        monkeypatch.delenv(missing)
    else:
        monkeypatch.setenv(missing, blank)

    assert not Settings(_env_file=None).hailiq_ready


@pytest.mark.parametrize(
    "typed", ["http://voyager:8080", "http://voyager:8080/", "http://voyager:8080/v1/"]
)
def test_hailiq_address_gets_its_v1(typed):
    """The address works with or without /v1 and a trailing slash."""
    assert Settings(_env_file=None, HAILIQ_BASE_URL=typed).hailiq_url == "http://voyager:8080/v1"


@pytest.mark.parametrize(
    "typed",
    [
        *["voyager:8080", "ftp://voyager", "http://"],
        *["http://voyager:bogus", "http://voyager:99999", "http://voyager:0"],
        *["http://voyager/v1?x=y", "http://voyager/v1#top", "http://me:pw@voyager"],
        *["http://voy\tager", "http://voyager/a\nb"],
    ],
)
def test_a_hailiq_address_that_isnt_one_is_rejected(typed):
    """A mistyped address stops LoreIQ at startup, not at the first reply."""
    with pytest.raises(ValidationError):
        Settings(_env_file=None, HAILIQ_BASE_URL=typed)


def test_the_hailiq_key_never_shows_in_the_settings_text():
    """Settings can be printed or logged without giving the key away."""
    settings = Settings(_env_file=None, HAILIQ_KEY="hq-secret")

    assert "hq-secret" not in repr(settings)
    assert "hq-secret" not in settings.model_dump_json()


@pytest.mark.parametrize("key", ["hq-secret\nextra", "hq-secret extra", "hq-secret\u2013"])
def test_a_malformed_hailiq_key_is_rejected_without_showing_it(key):
    """A key that can't be sent stops LoreIQ at startup, and the error doesn't repeat it."""
    with pytest.raises(ValidationError) as caught:
        Settings(_env_file=None, HAILIQ_KEY=key)

    assert "HAILIQ_KEY" in str(caught.value)
    assert "hq-secret" not in str(caught.value)


def test_hailiq_ignores_loreiq_prefixed_variables(monkeypatch):
    """Only the documented names set HailIQ up."""
    monkeypatch.setenv("LOREIQ_HAILIQ_URL", "http://voyager:8080")
    monkeypatch.setenv("LOREIQ_HAILIQ_KEY", "hq-secret")

    assert not Settings(_env_file=None).hailiq_ready
