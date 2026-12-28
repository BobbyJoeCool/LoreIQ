"""Settings, read from LOREIQ_* environment variables or a .env file."""

from pathlib import Path
from typing import Literal, get_args
from urllib.parse import urlsplit

import httpx2
from platformdirs import user_data_dir
from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def default_data_dir() -> Path:
    """The platform's app-data folder, e.g. ~/Library/Application Support/LoreIQ on macOS."""
    return Path(user_data_dir("LoreIQ", appauthor=False))


def default_ui_dir() -> Path:
    """The web app's build output in this repo: web/dist."""
    return Path(__file__).resolve().parents[2] / "web" / "dist"


# How long a model stays loaded after its last request (Ollama's keep_alive). The
# Settings screen offers these; Ollama's own default is 5 minutes.
KeepAlive = Literal["5m", "15m", "30m", "1h", "2h"]
KEEP_ALIVES: tuple[str, ...] = get_args(KeepAlive)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="LOREIQ_",
        env_file=".env",
        extra="ignore",
        # A rejected value may be a mistyped key: keep it out of the error text.
        hide_input_in_errors=True,
    )

    # Only reachable from this machine until LAN access is an explicit setting (Phase 4).
    host: str = "127.0.0.1"
    port: int = Field(default=8000, ge=1, le=65535)
    ollama_url: str = "http://localhost:11434"
    # The HailIQ gateway, for replies from hosted models, and LoreIQ's own app key for
    # it. Off unless both are set. They keep the names every HailIQ app uses, without
    # the LOREIQ_ prefix. The key is a SecretStr so printing settings never shows it.
    hailiq_url: str | None = Field(default=None, validation_alias="HAILIQ_BASE_URL")
    hailiq_key: SecretStr | None = Field(default=None, validation_alias="HAILIQ_KEY")
    # The edition pack LoreIQ's personas, prompts and lore types come from: the id
    # of an installed pack (the loreiq.packs entry points).
    pack: str = "codm"
    # The models for each mode, and how long each stays loaded. These are the
    # defaults: the Settings screen saves the DM's own choice in the database.
    # Prep (the chat) gets the bigger model; Live needs answers in seconds at the
    # table, so it gets a small one, chosen by running the eval set (Phase 4).
    prep_model: str = "gemma3:12b"
    live_model: str = "phi4-mini"
    prep_keep_alive: KeepAlive = "5m"
    live_keep_alive: KeepAlive = "30m"
    # Embeds lore for search. Changing it re-embeds every note once. Chosen by
    # measuring retrieval on a real campaign vault against nomic-embed-text.
    embed_model: str = "embeddinggemma"
    # Each mode's context window, in tokens: persona, campaign lore and (in Prep)
    # the recent conversation must fit, with room for the reply. gemma3:12b uses
    # about 8 GB at 8,192; a bigger window costs memory and time to the first
    # token. Live's prompt is short (persona, a little lore, one request).
    prep_num_ctx: int = Field(default=8192, ge=2048, le=131072)
    live_num_ctx: int = Field(default=4096, ge=2048, le=131072)
    # The one folder for everything LoreIQ saves: the database (loreiq.db) and its backups.
    data_dir: Path = Field(default_factory=default_data_dir)
    # The built web UI that the API serves at / (npm --prefix web run build).
    ui_dir: Path = Field(default_factory=default_ui_dir)
    log_level: Literal["critical", "error", "warning", "info", "debug"] = "info"

    @field_validator("hailiq_url")
    @classmethod
    def _tidy_hailiq_url(cls, value: str | None) -> str | None:
        """Check HailIQ's address and give it the /v1 its API lives under.

        Args:
            value: The address as typed, with or without /v1.

        Returns:
            The address ending in /v1, or None when it's blank.

        Raises:
            ValueError: It isn't a plain http(s) address: a bad port, a login, a query
                or a fragment counts as a mistake.
        """
        url = (value or "").strip().rstrip("/")
        if not url:
            return None
        parts = urlsplit(url)
        try:
            port_ok = parts.port != 0
        except ValueError:  # reading .port is what checks it's a number up to 65535
            port_ok = False
        try:
            # The HTTP client's own parser too: it refuses some things urlsplit lets
            # through (a tab inside), and would only say so once the app is built.
            httpx2.URL(url)
        except httpx2.InvalidURL:
            raise ValueError("must be a full address, like http://voyager:8080/v1") from None
        extras = parts.username is not None or "?" in url or "#" in url
        if parts.scheme not in ("http", "https") or not parts.hostname or not port_ok or extras:
            raise ValueError("must be a full address, like http://voyager:8080/v1")
        return url if url.endswith("/v1") else f"{url}/v1"

    @field_validator("hailiq_key")
    @classmethod
    def _tidy_hailiq_key(cls, value: SecretStr | None) -> SecretStr | None:
        """Trim the key, and treat a blank one (HAILIQ_KEY= in .env) as not set.

        Args:
            value: The key as typed.

        Returns:
            The trimmed key, or None when it's blank.

        Raises:
            ValueError: The key has a space, line break or non-ASCII character. It's
                sent as an HTTP header, which can't carry those, and the HTTP
                library's own error would show the key.
        """
        key = value.get_secret_value().strip() if value else ""
        if not all("!" <= char <= "~" for char in key):  # the printable ASCII range
            raise ValueError("must be one line of plain characters, with no spaces")
        return SecretStr(key) if key else None

    @property
    def hailiq_ready(self) -> bool:
        """Whether both the HailIQ address and key are set."""
        return self.hailiq_url is not None and self.hailiq_key is not None
