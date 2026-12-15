"""Live mode's quick buttons and the Live feed.

POST /api/campaigns/{id}/quick/{button} sends the pack's template for the button,
with the DM's optional one-line context, under the pack's Live persona, and
streams the reply as the chat does (sources, tokens, done; or an error). The lore
is found from the button's label and the context ("NPC in Brinemoor").

The reply becomes a card in the campaign's Live feed (D91, D92): saved when the
stream ends, "done" if the reply finished or "stopped" if the DM pressed Stop
partway. A reply that fails with a model error isn't saved, and nor is one asked
for with `save: false` (the Obsidian plugin's, which goes into a note, v1.1.6).

With `mode: "prep"` the tap answers as a tap at the start of a Prep chat does: the
button's Prep template under the Prep persona, with Prep's model (v1.1.6).

Each card belongs to a day of play (step 5.4): the campaign's latest day, or a new
one when that day's last card is more than DAY_GAP old. Clear feed hides the
cards from the Live screen (cleared_at); the history keeps them.
"""

import logging
import sqlite3
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field

from loreiq_core.campaigns import NOT_FOUND, Campaign, fetch
from loreiq_core.chat import (
    ChatEvent,
    ChatMessage,
    DoneEvent,
    ErrorEvent,
    ErrorResponse,
    OpenReply,
    SourcesEvent,
    TokenEvent,
    build_messages,
    chat_campaign,
    error_code,
    focus_field,
    lore_budget,
    reply_lore,
    start_reply,
)
from loreiq_core.db import connect, get_db, utc_now
from loreiq_core.errors import api_error
from loreiq_core.model_settings import request_config
from loreiq_core.models import ChatModel, EmbedModel, Message, ModelError, get_chat_model
from loreiq_core.pack import Mode, Pack, QuickButton, active_pack
from loreiq_core.prompt import build_system_prompt, lore_section
from loreiq_core.retrieve import Retrieval, estimate_tokens, fold
from loreiq_core.settings import Settings

router = APIRouter(tags=["live"])
logger = logging.getLogger(__name__)

MAX_INPUT = 200
# What a template's {input} reads when the DM gave no context.
NO_INPUT = "nothing"
PAGE_SIZE = 50
# A gap longer than this between two cards starts a new day of play, so a session
# that runs past midnight stays one day (D135). Migration 10 uses the same rule.
DAY_GAP = timedelta(hours=6)
MAX_PAGE_SIZE = 100
# How many of the campaign's names a template's {names} lists, at most.
MAX_NAMES = 200
# And how much of the mode's context window they may take (an eighth, up to
# 1,000 tokens), so long names can't crowd out the lore and the template.
NAMES_SHARE = 8
MAX_NAMES_TOKENS = 1000
# What {names} reads when the campaign has none yet.
NO_NAMES = "(none yet)"

Db = Annotated[sqlite3.Connection, Depends(get_db)]
CardState = Literal["done", "stopped"]


class QuickRequest(BaseModel):
    input: str = Field(
        default="",
        max_length=MAX_INPUT,
        description='The DM\'s optional one-line context, such as "in Brinemoor"',
    )
    mode: Mode = Field(
        default="live",
        description="Live: the button's Live template and persona, with Live's model. Prep: its"
        " Prep template and persona, with Prep's model, as a tap that starts a Prep chat",
    )
    focus_file: str | None = focus_field()
    save: bool = Field(
        default=True,
        description="Save the reply as a card in the Live feed. False for a tap whose reply"
        " goes elsewhere, such as into a note from the Obsidian plugin",
    )


class QuickErrorDetail(BaseModel):
    code: Literal["quick_button_not_found"]
    message: str


class QuickErrorResponse(BaseModel):
    detail: QuickErrorDetail


class LiveCard(BaseModel):
    id: int
    button: str = Field(description="The pack's button id; its label comes from GET /api/pack")
    input: str
    reply: str
    state: CardState = Field(description='"stopped": the DM pressed Stop partway')
    sources: SourcesEvent = Field(description="The lore the reply was given")
    created_at: str


class LiveCardPage(BaseModel):
    cards: list[LiveCard] = Field(description="Newest first")
    more: bool = Field(description="Whether older cards remain (ask with before=)")


# --- Building the request -------------------------------------------------------------


def query_for(button: QuickButton, text: str) -> list[Message]:
    """What the lore is found from: the button's label and the DM's context."""
    return [Message("user", f"{button.label} {text.strip()}".strip())]


def quick_request(
    pack: Pack, button: QuickButton, mode: Mode, campaign: Campaign, text: str, retrieval: Retrieval
) -> str:
    """The DM's message a tap sends: the button's template for the mode, filled."""
    template = pack.template(button.template_for(mode))
    values = {
        "input": text.strip() or NO_INPUT,
        "campaign": campaign.name,
        "lore": lore_section(retrieval.entries) if retrieval.entries else "(none found)",
        "names": ", ".join(retrieval.names) or NO_NAMES,
    }
    return template.fill(**{slot: values[slot] for slot in template.slots})


def lore_in_template(pack: Pack, button: QuickButton, mode: Mode) -> bool:
    """Whether the button's template places {lore} itself, rather than the system message."""
    return "lore" in pack.template(button.template_for(mode)).slots


def quick_label(button: QuickButton, text: str) -> str:
    """How a tap at the start of a chat shows as the DM's turn: "🧑 NPC — a dwarf smith"."""
    title = f"{button.icon} {button.label}".strip()
    return f"{title} — {text.strip()}" if text.strip() else title


def quick_messages(
    pack: Pack, button: QuickButton, campaign: Campaign, text: str, retrieval: Retrieval
) -> list[Message]:
    """The Live persona, the campaign and the lore as the system message (as the
    chat has it), then the button's template as the DM's message. A template that
    places {lore} itself gets the lore there instead."""
    lore_in_system = [] if lore_in_template(pack, button, "live") else retrieval.entries
    system = build_system_prompt(pack.persona("live"), campaign, lore_in_system)
    user = quick_request(pack, button, "live", campaign, text, retrieval)
    return [Message("system", system), Message("user", user)]


def prep_quick_messages(
    pack: Pack,
    button: QuickButton,
    campaign: Campaign,
    text: str,
    retrieval: Retrieval,
    num_ctx: int,
) -> tuple[str, list[Message]]:
    """A tap at the start of a chat: the DM's message (the Prep template, filled)
    and what the model is sent, as the chat builds it under the Prep persona."""
    request = quick_request(pack, button, "prep", campaign, text, retrieval)
    in_system = None if lore_in_template(pack, button, "prep") else retrieval
    history = [ChatMessage(role="user", content=request)]
    return request, build_messages(history, campaign, in_system, num_ctx)


def names_in_use(db_path: Path, campaign_id: int) -> list[str]:
    """The campaign's lore entry names, then their aliases, each once (ignoring case
    and accents), up to MAX_NAMES. DM-only entries count: the reply is the DM's."""
    connection = connect(db_path)
    try:
        rows = connection.execute(
            "SELECT name FROM ("
            " SELECT name, 0 AS kind FROM lore_entries WHERE campaign_id = ?"
            " UNION ALL"
            " SELECT a.alias, 1 FROM lore_aliases a JOIN lore_entries e ON e.id = a.entry_id"
            " WHERE e.campaign_id = ?"
            ") ORDER BY kind, name COLLATE NOCASE",
            (campaign_id, campaign_id),
        ).fetchall()
    finally:
        connection.close()
    names: dict[str, str] = {}
    for (name,) in rows:
        names.setdefault(fold(name.strip()), name.strip())
    return [name for key, name in names.items() if key][:MAX_NAMES]


def fit_names(names: list[str], num_ctx: int) -> list[str]:
    """The names, in order, that fit the names' share of the context window."""
    budget = min(MAX_NAMES_TOKENS, num_ctx // NAMES_SHARE)
    kept: list[str] = []
    for name in names:
        if estimate_tokens(", ".join([*kept, name])) > budget:
            break
        kept.append(name)
    return kept


async def quick_lore(
    db_path: Path,
    pack: Pack,
    button: QuickButton,
    campaign: Campaign,
    text: str,
    embedder: EmbedModel,
    settings: Settings,
    num_ctx: int,
    mode: Mode = "live",
    focus_file: str | None = None,
) -> Retrieval:
    """The lore for a tap, to fit the mode's context window (`num_ctx`) beside its
    persona and template, with the campaign's names when the template lists them.
    The eval set calls this directly, as it does the chat's."""
    template = pack.template(button.template_for(mode))
    names: list[str] = []
    if "names" in template.slots:
        names = fit_names(names_in_use(db_path, campaign.id), num_ctx)
    budget = lore_budget(
        campaign,
        [ChatMessage(role="user", content=template.text + text + ", ".join(names))],
        num_ctx,
        pack.persona(mode),
    )
    retrieval = await reply_lore(
        db_path,
        campaign,
        query_for(button, text),
        embedder,
        settings,
        budget,
        "quick",
        focus_file,
    )
    retrieval.names = names
    return retrieval


# --- The button ------------------------------------------------------------------------


def find_button(button: str) -> QuickButton:
    """The active pack's quick button with this id, or the 404 error."""
    found = active_pack().quick_button(button)
    if found is None:
        raise api_error(404, "quick_button_not_found", f'There\'s no quick button "{button}".')
    return found


async def open_quick_reply(
    button: str,
    request: Request,
    campaign: Annotated[Campaign, Depends(chat_campaign)],
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
    body: QuickRequest | None = None,
) -> tuple[Campaign, QuickButton, QuickRequest, OpenReply]:
    """Start a quick button's reply (lore found, model streaming) before the response begins, so
    Ollama's failures are a 503."""
    found = find_button(button)
    body = body or QuickRequest()
    text = body.input
    mode = body.mode
    settings = request.app.state.settings
    config = request_config(mode, request)
    pack = active_pack()

    def build(retrieval: Retrieval) -> list[Message]:
        """Live: the Live persona and template. Prep: as a tap that starts a Prep chat."""
        if mode == "prep":
            return prep_quick_messages(pack, found, campaign, text, retrieval, config.num_ctx)[1]
        return quick_messages(pack, found, campaign, text, retrieval)

    reply = await start_reply(
        request,
        chat_model,
        config,
        lambda: quick_lore(
            request.app.state.db_path,
            pack,
            found,
            campaign,
            text,
            chat_model,
            settings,
            config.num_ctx,
            mode,
            body.focus_file,
        ),
        build,
    )
    return campaign, found, body, reply


@router.post(
    "/campaigns/{campaign_id}/quick/{button}",
    responses={
        404: {"model": QuickErrorResponse, "description": "No such campaign or button"},
        503: {"model": ErrorResponse, "description": "Ollama failed before the reply began"},
    },
)
async def quick(
    opened: Annotated[
        tuple[Campaign, QuickButton, QuickRequest, OpenReply], Depends(open_quick_reply)
    ],
    request: Request,
) -> AsyncIterator[ChatEvent]:
    """Stream a quick button's reply and save it as a card when it ends. If the
    client disconnects (the DM pressed Stop), the reply so far is saved as stopped.
    With `save: false`, nothing is saved either way."""
    campaign, button, body, reply = opened
    text = body.input
    pieces: list[str] = []
    # Finished, or failed, or not to be saved: either way, nothing left to save on exit.
    settled = not body.save
    try:
        yield reply.sources
        if reply.first is not None:
            pieces.append(reply.first)
            yield TokenEvent(text=reply.first)
        async for piece in reply.rest:
            pieces.append(piece)
            yield TokenEvent(text=piece)
        if not settled:
            settled = True
            # Saved before "done", so a client that reloads the feed then finds the card.
            save_card(
                request.app.state.db_path, campaign.id, button.id, text, pieces, reply, "done"
            )
        yield DoneEvent()
    except ModelError as error:
        settled = True
        yield ErrorEvent(code=error_code(error), message=str(error))
    finally:
        if not settled:
            save_card(
                request.app.state.db_path, campaign.id, button.id, text, pieces, reply, "stopped"
            )
        await reply.rest.aclose()


def save_card(
    db_path: Path,
    campaign_id: int,
    button: str,
    text: str,
    pieces: list[str],
    reply: OpenReply,
    state: CardState,
) -> None:
    """Save a reply as a card in the campaign's Live feed, in its day of play. A campaign deleted
    meanwhile, or a database error, saves nothing (and logs the error)."""
    sources = reply.sources.model_dump_json(exclude={"type"})
    now = utc_now()
    connection = connect(db_path)
    try:
        if connection.execute("SELECT 1 FROM campaigns WHERE id = ?", (campaign_id,)).fetchone():
            day_id = assign_day(connection, campaign_id, now)
            connection.execute(
                "INSERT INTO live_cards"
                " (campaign_id, day_id, button, input, reply, state, sources, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (campaign_id, day_id, button, text, "".join(pieces), state, sources, now),
            )
            connection.commit()
    except sqlite3.Error:
        # The reply already reached the DM; losing its card shouldn't break the stream.
        logger.exception("couldn't save the live card for campaign %d", campaign_id)
    finally:
        connection.close()


def stamp(text: str) -> datetime:
    """A stored UTC timestamp as a datetime."""
    return datetime.fromisoformat(text)


def assign_day(connection: sqlite3.Connection, campaign_id: int, now: str) -> int:
    """The day of play a card saved `now` belongs to: the campaign's latest day if
    its last card is at most DAY_GAP old (its updated_at moves to now), else a new day."""
    latest = connection.execute(
        "SELECT id, updated_at FROM live_days WHERE campaign_id = ?"
        " ORDER BY updated_at DESC, id DESC LIMIT 1",
        (campaign_id,),
    ).fetchone()
    if latest is not None and stamp(now) - stamp(latest["updated_at"]) <= DAY_GAP:
        connection.execute("UPDATE live_days SET updated_at = ? WHERE id = ?", (now, latest["id"]))
        return latest["id"]
    cursor = connection.execute(
        "INSERT INTO live_days (campaign_id, title, started_at, updated_at) VALUES (?, NULL, ?, ?)",
        (campaign_id, now, now),
    )
    return cursor.lastrowid


def card_from_row(row: sqlite3.Row) -> LiveCard:
    """A Live card from its database row."""
    return LiveCard(
        id=row["id"],
        button=row["button"],
        input=row["input"],
        reply=row["reply"],
        state=row["state"],
        sources=SourcesEvent.model_validate_json(row["sources"]),
        created_at=row["created_at"],
    )


# --- The feed --------------------------------------------------------------------------


@router.get("/campaigns/{campaign_id}/live-cards", responses=NOT_FOUND)
def list_cards(
    campaign_id: int,
    db: Db,
    before: Annotated[int | None, Query(description="Only cards older than this id")] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = PAGE_SIZE,
) -> LiveCardPage:
    """The campaign's Live feed, newest first, a page at a time. Cleared cards
    aren't in it (they stay in the history)."""
    fetch(db, campaign_id)
    rows = db.execute(
        "SELECT id, button, input, reply, state, sources, created_at FROM live_cards"
        " WHERE campaign_id = ? AND cleared_at IS NULL AND (? IS NULL OR id < ?)"
        " ORDER BY id DESC LIMIT ?",
        (campaign_id, before, before, limit + 1),
    ).fetchall()
    cards = [card_from_row(row) for row in rows[:limit]]
    return LiveCardPage(cards=cards, more=len(rows) > limit)


@router.delete("/campaigns/{campaign_id}/live-cards", status_code=204, responses=NOT_FOUND)
def clear_cards(campaign_id: int, db: Db) -> Response:
    """Clear the campaign's Live feed. The cards stay in the history (D137)."""
    fetch(db, campaign_id)
    db.execute(
        "UPDATE live_cards SET cleared_at = ? WHERE campaign_id = ? AND cleared_at IS NULL",
        (utc_now(), campaign_id),
    )
    db.commit()
    return Response(status_code=204)
