"""Settings, read from LOREIQ_* environment variables or a .env file."""

from pathlib import Path
from typing import Literal, get_args

from platformdirs import user_data_dir
from pydantic import Field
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
    model_config = SettingsConfigDict(env_prefix="LOREIQ_", env_file=".env", extra="ignore")

    # Only reachable from this machine until LAN access is an explicit setting (Phase 4).
    host: str = "127.0.0.1"
    port: int = Field(default=8000, ge=1, le=65535)
    ollama_url: str = "http://localhost:11434"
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
