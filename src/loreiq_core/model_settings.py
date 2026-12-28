"""Each mode's model, and the Settings screen that changes it.

Prep (the chat) and Live (the quick buttons) each have their own model, context
window and keep-alive. The DM picks the model and keep-alive per mode on the
Settings screen, saved in `app_settings`; anything not picked there comes from
the environment (.env) or the built-in default (D98). Context windows stay in the
environment (D89).

Each mode also picks who answers: Ollama, or HailIQ with one of its aliases. One paid
replies choice and one privacy choice go with every HailIQ request. The HailIQ key is
only ever in the environment, and without it every mode uses Ollama. HailIQ also stays
off until the DM has confirmed, once for both modes, that notes may be sent to it.

GET /api/model-settings     what the Settings screen shows
PUT /api/model-settings/{mode}   change or reset a mode's model, keep-alive or provider
PUT /api/hailiq-settings    change or reset HailIQ's paid replies and privacy
GET /api/hailiq             whether HailIQ answers, and its aliases
POST /api/model-settings/{mode}/warm   load a mode's model now (opening Live)
"""

import os
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal, cast, get_args

import anyio
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from loreiq_core.access import AccessErrorResponse, require_mac
from loreiq_core.db import connect, utc_now
from loreiq_core.errors import api_error
from loreiq_core.hailiq import CostMode, HailIQClient, Privacy
from loreiq_core.models import (
    ChatModel,
    InstalledModel,
    ModelError,
    ModelNotFound,
    ModelUnavailable,
    RunOptions,
    get_chat_model,
    is_installed,
)
from loreiq_core.pack import MODES, Mode, active_pack
from loreiq_core.settings import KEEP_ALIVES, KeepAlive, Settings

router = APIRouter(tags=["model settings"])

# Live answers are three one-sentence options, about 100-150 tokens. The cap
# stops a reply that runs on from holding the table up.
LIVE_NUM_PREDICT = 300
# The memory a model needs beyond its size, for its context: an estimate, about
# right for the 4-12B models LoreIQ suggests (D90).
CONTEXT_BYTES_PER_TOKEN = 128 * 1024
# The share of the computer's memory the two models may use together before the
# Settings screen warns: the system and other apps need the rest.
MEMORY_SHARE = 0.75

Provider = Literal["ollama", "hailiq"]
# The HailIQ alias each mode starts on: quick answers at the table, better writing in Prep.
DEFAULT_ALIASES: dict[Mode, str] = {"prep": "smart", "live": "fast"}
# Nothing costs money until the DM says so.
DEFAULT_PAID_REPLIES: CostMode = "free"
DEFAULT_PRIVACY: Privacy = "open"

MODE_LABELS = {"prep": "Prep", "live": "Live"}


@dataclass(frozen=True)
class ModeConfig:
    """How a mode's requests run."""

    mode: Mode
    model: str
    keep_alive: KeepAlive
    num_ctx: int
    num_predict: int | None
    provider: Provider = "ollama"
    alias: str = ""  # HailIQ's; the model above still answers when HailIQ can't
    paid_replies: CostMode = DEFAULT_PAID_REPLIES
    privacy: Privacy = DEFAULT_PRIVACY

    def options(self) -> RunOptions:
        """The Ollama options for a request in this mode."""
        return RunOptions(
            num_ctx=self.num_ctx, num_predict=self.num_predict, keep_alive=self.keep_alive
        )


def defaults(mode: Mode, settings: Settings) -> tuple[str, KeepAlive]:
    """The mode's default model and keep-alive: from .env, or built in."""
    if mode == "live":
        return settings.live_model, settings.live_keep_alive
    return settings.prep_model, settings.prep_keep_alive


def saved(connection: sqlite3.Connection) -> dict[str, str]:
    """Every saved app setting, by key."""
    return dict(connection.execute("SELECT key, value FROM app_settings").fetchall())


def hailiq_choices(rows: dict[str, str]) -> tuple[CostMode, Privacy]:
    """The saved paid replies and privacy choices. A value this version doesn't know counts
    as not saved, so it can never turn on paid replies."""
    paid, privacy = rows.get("hailiq.paid_replies"), rows.get("hailiq.privacy")
    return (
        cast(CostMode, paid) if paid in get_args(CostMode) else DEFAULT_PAID_REPLIES,
        cast(Privacy, privacy) if privacy in get_args(Privacy) else DEFAULT_PRIVACY,
    )


def hailiq_confirmed(rows: dict[str, str]) -> bool:
    """Whether the DM has agreed to notes being sent to HailIQ.

    Args:
        rows: The saved app settings.

    Returns:
        True only for the exact value LoreIQ saves on confirming.
    """
    return rows.get("hailiq.confirmed") == "yes"


def config_from(mode: Mode, settings: Settings, rows: dict[str, str]) -> ModeConfig:
    """A mode's model and options: the saved choice where there is one, else the default from
    settings."""
    model, keep_alive = defaults(mode, settings)
    stored = rows.get(f"{mode}.keep_alive", keep_alive)
    # Anything else is a value another version of LoreIQ saved: use the default.
    if stored in KEEP_ALIVES:
        keep_alive = cast(KeepAlive, stored)
    paid_replies, privacy = hailiq_choices(rows)
    # A saved HailIQ choice waits, unused, while its address, key or confirmation is missing.
    chosen = rows.get(f"{mode}.provider") == "hailiq"
    on_hailiq = chosen and settings.hailiq_ready and hailiq_confirmed(rows)
    return ModeConfig(
        mode=mode,
        model=rows.get(f"{mode}.model", model),
        keep_alive=keep_alive,
        num_ctx=settings.live_num_ctx if mode == "live" else settings.prep_num_ctx,
        num_predict=LIVE_NUM_PREDICT if mode == "live" else None,
        provider="hailiq" if on_hailiq else "ollama",
        alias=rows.get(f"{mode}.alias", DEFAULT_ALIASES[mode]),
        paid_replies=paid_replies,
        privacy=privacy,
    )


def mode_config(mode: Mode, settings: Settings, db_path: Path) -> ModeConfig:
    """The mode's model and options, read fresh for each request so a change on
    the Settings screen applies to the next one."""
    connection = connect(db_path)
    try:
        return config_from(mode, settings, saved(connection))
    finally:
        connection.close()


def request_config(mode: Mode, request: Request) -> ModeConfig:
    """The mode's model and options, as the request's app has them now."""
    return mode_config(mode, request.app.state.settings, request.app.state.db_path)


def total_memory() -> int | None:
    """This computer's memory in bytes, or None where the OS won't say."""
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return None


def save_choices(db_path: Path, choices: dict[str, str | None]) -> None:
    """Save app settings by key, all or none. None deletes the row, so the default applies."""
    connection = connect(db_path)
    try:
        with connection:
            for key, value in choices.items():
                if value is None:
                    connection.execute("DELETE FROM app_settings WHERE key = ?", (key,))
                else:
                    connection.execute(
                        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)"
                        " ON CONFLICT (key) DO UPDATE SET value = excluded.value,"
                        " updated_at = excluded.updated_at",
                        (key, value, utc_now()),
                    )
    finally:
        connection.close()


# --- The API -------------------------------------------------------------------------


class ModeSettings(BaseModel):
    model: str = Field(description="The model this mode uses now")
    keep_alive: KeepAlive
    default_model: str = Field(description="The model a reset goes back to")
    default_keep_alive: KeepAlive
    num_ctx: int = Field(description="The context window, in tokens (set in .env)")
    installed: bool | None = Field(description="Whether the model is installed; null if unknown")
    provider: Provider = Field(
        description="Who answers now; always ollama while HailIQ isn't set up"
    )
    alias: str = Field(description="The HailIQ alias this mode asks for")
    default_alias: str = Field(description="The alias a reset goes back to")


class ModelInfo(BaseModel):
    name: str
    size: int = Field(description="Bytes on disk")
    parameter_size: str = Field(description='e.g. "4.3B"; empty if Ollama doesn\'t say')
    recommended: list[Mode] = Field(description="The modes the pack recommends it for")


class MemoryCheck(BaseModel):
    needed: int = Field(description="Bytes both models need together, estimated")
    limit: int = Field(description="The share of this computer's memory they may use")
    total: int = Field(description="This computer's memory, in bytes")
    fits: bool


class HailIQSettings(BaseModel):
    """The choices that go with every HailIQ reply, in Prep and Live alike, and whether HailIQ
    is set up. Set up doesn't mean reachable: nothing is sent to find out."""

    ready: bool = Field(description="Whether HailIQ's address and key are both set in .env")
    confirmed: bool = Field(
        description="Whether the DM has confirmed that notes may be sent to HailIQ"
    )
    paid_replies: CostMode = Field(
        description="free: never paid; free-first: paid once every free model fails; paid"
    )
    privacy: Privacy = Field(
        description="open: any provider; no-train: only those that don't train on the text"
    )


class ModelSettings(BaseModel):
    prep: ModeSettings
    live: ModeSettings
    keep_alives: list[KeepAlive] = Field(description="The keep-alive choices, shortest first")
    ollama: Literal["ok", "unavailable", "error"] = Field(
        description="Whether the installed models could be listed"
    )
    models: list[ModelInfo] = Field(
        description="The installed models that can chat, by name; empty unless ok"
    )
    memory: MemoryCheck | None = Field(description="Null when Ollama or the computer can't say")
    hailiq: HailIQSettings


class ModeChange(BaseModel):
    """Only the fields sent change. A field sent as null goes back to its default."""

    model: str | None = Field(default=None, min_length=1, max_length=200)
    keep_alive: KeepAlive | None = None
    provider: Provider | None = None
    # HailIQ names its aliases freely, spaces included: only a blank one can't be right.
    alias: str | None = Field(default=None, max_length=200, pattern=r"\S")
    confirm_hailiq: bool = Field(
        default=False,
        description="With provider hailiq: the DM agrees to notes being sent to HailIQ."
        " Needed once; it then covers both modes",
    )


class HailIQChange(BaseModel):
    """Only the fields sent change. A field sent as null goes back to its default."""

    paid_replies: CostMode | None = None
    privacy: Privacy | None = None
    confirmed: None = Field(
        default=None,
        description="Sent as null, takes back the DM's agreement and puts both modes on Ollama",
    )


class HailIQState(BaseModel):
    """Whether HailIQ answers right now."""

    state: Literal["not_set_up", "ok", "unavailable", "error"]
    message: str | None = Field(description="What went wrong; null when nothing did")
    aliases: list[str] = Field(description="The aliases that can chat; empty unless ok")


SettingsErrorCode = Literal[
    "model_not_installed",
    "model_not_found",
    "ollama_unavailable",
    "ollama_error",
    "hailiq_not_set_up",
    "hailiq_not_confirmed",
]


class SettingsErrorDetail(BaseModel):
    code: SettingsErrorCode
    message: str


class SettingsErrorResponse(BaseModel):
    detail: SettingsErrorDetail


def memory_check(
    configs: list[ModeConfig], models: list[InstalledModel], total: int | None
) -> MemoryCheck | None:
    """Both modes' models plus their contexts against a share of the memory (D90).
    One model used by both modes loads once, at the larger context."""
    if total is None:
        return None
    sizes = {model.name: model.size for model in models}
    contexts: dict[str, int] = {}
    for config in configs:
        name = next((n for n in sizes if is_installed(config.model, [n])), None)
        if name is None:
            return None  # a model that isn't installed has no size to count
        contexts[name] = max(contexts.get(name, 0), config.num_ctx)
    needed = sum(sizes[name] + ctx * CONTEXT_BYTES_PER_TOKEN for name, ctx in contexts.items())
    limit = int(total * MEMORY_SHARE)
    return MemoryCheck(needed=needed, limit=limit, total=total, fits=needed <= limit)


async def describe(request: Request, chat_model: ChatModel) -> ModelSettings:
    """What the Settings screen shows: each mode's model and keep-alive with their defaults, the
    installed models, and whether Ollama could list them."""
    settings = request.app.state.settings
    pack = active_pack()
    connection = connect(request.app.state.db_path)
    try:
        rows = saved(connection)
    finally:
        connection.close()
    paid_replies, privacy = hailiq_choices(rows)
    configs = {mode: config_from(mode, settings, rows) for mode in MODES}

    installed: list[InstalledModel] | None = None
    ollama: Literal["ok", "unavailable", "error"] = "ok"
    try:
        installed = await chat_model.installed_models()
    except ModelUnavailable:
        ollama = "unavailable"
    except ModelError:
        ollama = "error"
    names = [model.name for model in installed or []]
    chat_models = await chatting(chat_model, installed or [])

    def mode_settings(mode: Mode) -> ModeSettings:
        """One mode's settings, with whether its model is installed (None when Ollama couldn't list
        them)."""
        config = configs[mode]
        model, keep_alive = defaults(mode, settings)
        return ModeSettings(
            model=config.model,
            keep_alive=config.keep_alive,
            default_model=model,
            default_keep_alive=keep_alive,
            num_ctx=config.num_ctx,
            installed=None if installed is None else is_installed(config.model, names),
            provider=config.provider,
            alias=config.alias,
            default_alias=DEFAULT_ALIASES[mode],
        )

    models = [
        ModelInfo(
            name=model.name,
            size=model.size,
            parameter_size=model.parameter_size,
            recommended=[
                mode
                for mode in MODES
                if any(is_installed(name, [model.name]) for name in pack.recommends(mode))
            ],
        )
        for model in sorted(chat_models, key=lambda m: m.name)
    ]
    return ModelSettings(
        prep=mode_settings("prep"),
        live=mode_settings("live"),
        keep_alives=[cast(KeepAlive, choice) for choice in KEEP_ALIVES],
        ollama=ollama,
        models=models,
        memory=None
        if installed is None
        else memory_check(list(configs.values()), installed, total_memory()),
        hailiq=HailIQSettings(
            ready=settings.hailiq_ready,
            confirmed=hailiq_confirmed(rows),
            paid_replies=paid_replies,
            privacy=privacy,
        ),
    )


async def chatting(chat_model: ChatModel, models: list[InstalledModel]) -> list[InstalledModel]:
    """The models that can chat, asked about all at once: the picker leaves out
    embedding models, which can't answer a chat."""
    results: dict[str, bool] = {}

    async def check(name: str) -> None:
        """Record whether Ollama can chat with the named model."""
        results[name] = await chat_model.can_chat(name)

    async with anyio.create_task_group() as group:
        for model in models:
            group.start_soon(check, model.name)
    return [model for model in models if results[model.name]]


@router.get("/model-settings")
async def get_model_settings(
    request: Request, chat_model: Annotated[ChatModel, Depends(get_chat_model)]
) -> ModelSettings:
    """Each mode's model and keep-alive, the installed models to choose from, and
    whether the chosen pair fits in memory. 200 even when Ollama is down."""
    return await describe(request, chat_model)


@router.put(
    "/model-settings/{mode}",
    responses={
        403: {"model": AccessErrorResponse, "description": "Only the Mac may change settings"},
        422: {
            "model": SettingsErrorResponse,
            "description": "The model isn't installed, or HailIQ isn't set up or confirmed",
        },
        503: {"model": SettingsErrorResponse, "description": "Ollama couldn't list the models"},
    },
)
async def change_model_settings(
    mode: Mode,
    change: ModeChange,
    request: Request,
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> ModelSettings:
    """Save a mode's model, keep-alive, provider or HailIQ alias, or (sent as null) go back
    to the default. HailIQ can't be picked until its address and key are set and the DM
    has confirmed it, which `confirm_hailiq` does in the same save.
    A model must be installed: picking one Ollama doesn't have would only fail later.
    Only the Mac running LoreIQ may change settings (D72)."""
    require_mac(request)
    sent = change.model_fields_set
    confirming: dict[str, str | None] = {}
    if change.provider == "hailiq":
        if not request.app.state.settings.hailiq_ready:
            raise api_error(
                422,
                "hailiq_not_set_up",
                "HailIQ isn't set up. Add HAILIQ_BASE_URL and HAILIQ_KEY to .env,"
                " then restart LoreIQ.",
            )
        connection = connect(request.app.state.db_path)
        try:
            confirmed = hailiq_confirmed(saved(connection))
        finally:
            connection.close()
        if not confirmed and not change.confirm_hailiq:
            raise api_error(
                422,
                "hailiq_not_confirmed",
                "Confirm first that campaign notes may be sent to HailIQ.",
            )
        if not confirmed:
            # A choice saved before there was a confirmation shows as Ollama. Forget it, so
            # agreeing for one mode never switches the other one behind the DM's back.
            confirming = {f"{other}.provider": None for other in MODES}
            confirming["hailiq.confirmed"] = "yes"
    if "model" in sent and change.model is not None:
        try:
            names = await chat_model.list_models()
        except ModelUnavailable as error:
            raise api_error(503, "ollama_unavailable", str(error)) from error
        except ModelError as error:
            raise api_error(503, "ollama_error", str(error)) from error
        if not is_installed(change.model, names):
            raise api_error(
                422,
                "model_not_installed",
                f'The model "{change.model}" isn\'t installed. Run `ollama pull {change.model}`'
                " first.",
            )

    names = ("model", "keep_alive", "provider", "alias")
    save_choices(
        request.app.state.db_path,
        confirming | {f"{mode}.{name}": getattr(change, name) for name in names if name in sent},
    )
    return await describe(request, chat_model)


@router.put(
    "/hailiq-settings",
    responses={
        403: {"model": AccessErrorResponse, "description": "Only the Mac may change settings"}
    },
)
async def change_hailiq_settings(
    change: HailIQChange,
    request: Request,
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> ModelSettings:
    """Save the paid replies or privacy choice for every HailIQ reply, or (sent as null) go
    back to the default or take back the confirmation. Only the Mac running LoreIQ may change
    settings (D72)."""
    require_mac(request)
    sent = change.model_fields_set
    choices = {f"hailiq.{name}": getattr(change, name) for name in sent}
    if "confirmed" in sent:
        choices |= {f"{mode}.provider": None for mode in MODES}
    save_choices(request.app.state.db_path, choices)
    return await describe(request, chat_model)


@router.get("/hailiq")
async def get_hailiq(request: Request) -> HailIQState:
    """Ask HailIQ for its aliases, which also shows that it answers and takes the key. Sends
    the key, never any notes. 200 even when HailIQ is down."""
    client: HailIQClient | None = request.app.state.hailiq
    if client is None:
        return HailIQState(state="not_set_up", message=None, aliases=[])
    try:
        aliases = await client.list_aliases()
    except ModelUnavailable as error:
        return HailIQState(state="unavailable", message=str(error), aliases=[])
    except ModelError as error:
        return HailIQState(state="error", message=str(error), aliases=[])
    return HailIQState(state="ok", message=None, aliases=aliases)


@router.post(
    "/model-settings/{mode}/warm",
    status_code=204,
    responses={503: {"model": SettingsErrorResponse, "description": "Ollama couldn't load it"}},
)
async def warm(
    mode: Mode, request: Request, chat_model: Annotated[ChatModel, Depends(get_chat_model)]
) -> Response:
    """Load the mode's Ollama model now, with the options its requests use, so the first
    request doesn't wait for it. The Live screen calls this when it opens. Done when the
    mode uses HailIQ too, so Ollama can step in without a wait."""
    config = request_config(mode, request)
    try:
        await chat_model.load(config.model, config.options())
    except ModelNotFound as error:
        raise api_error(503, "model_not_found", missing_message(mode, error.model)) from error
    except ModelUnavailable as error:
        raise api_error(503, "ollama_unavailable", str(error)) from error
    except ModelError as error:
        raise api_error(503, "ollama_error", str(error)) from error
    return Response(status_code=204)


def missing_message(mode: Mode, model: str) -> str:
    """The message for a mode whose model isn't installed, with the command that installs it."""
    return (
        f'The {MODE_LABELS[mode]} model "{model}" isn\'t installed. Pick another in Settings,'
        f" or run `ollama pull {model}`."
    )
