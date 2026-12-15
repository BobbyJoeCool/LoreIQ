"""Prep actions (step 6.1): Consequences, Loose threads, Stress test, Generate and
Recap to prep, offered on the empty chat. Each is one of the pack's `prep_actions`:
the DM's answer to its small form fills its template, which starts a new chat
under the Prep persona, shown by its label ("🎲 Consequences — they burned the
warehouse") as a quick button's tap is (conversations.py).

An action's lore is gathered one of three ways (the pack's `lore`):

- "search": found from the DM's input (and choice), as the chat finds lore;
- "recaps": the campaign's newest session recaps that fit, oldest first;
- "recap": one recap the DM picks, the latest by default.

Recaps are lore entries of type "recap", in name order with numbers compared as
numbers, so "Session 2" comes before "Session 10" (D150).

GET /api/campaigns/{id}/recaps lists them in that order, for the picker.
"""

import re
import sqlite3
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from loreiq_core.campaigns import NOT_FOUND, Campaign, fetch
from loreiq_core.chat import ChatMessage, build_messages, lore_budget, reply_lore
from loreiq_core.db import connect, get_db
from loreiq_core.errors import api_error
from loreiq_core.models import EmbedModel, Message
from loreiq_core.pack import Pack, PrepAction
from loreiq_core.prompt import lore_section
from loreiq_core.retrieve import (
    Reason,
    Retrieval,
    RetrievedChunk,
    RetrievedEntry,
    chunk_tokens,
    entry_heading_tokens,
)
from loreiq_core.settings import Settings

router = APIRouter(tags=["prep"])

MAX_ACTION_INPUT = 1000
# What a template's {input} reads when an optional input was left empty.
NO_INPUT = "nothing"

Db = Annotated[sqlite3.Connection, Depends(get_db)]


class PrepStart(BaseModel):
    """A chat started from a Prep action, with the DM's answers to its form."""

    action: str = Field(description="The pack's action id, as GET /api/pack lists it")
    input: str = Field(
        default="",
        max_length=MAX_ACTION_INPUT,
        description="The DM's answer to the action's input, if it has one",
    )
    choice: str | None = Field(default=None, description="One of the action's choices")
    recap_id: int | None = Field(
        default=None, description='For a "recap" action: the recap; the latest if left out'
    )


class Recap(BaseModel):
    id: int
    name: str


class RecapList(BaseModel):
    recaps: list[Recap] = Field(description="Oldest first: by name, numbers as numbers")


# --- Recaps --------------------------------------------------------------------------


def name_order(name: str) -> list[tuple[int, int | str]]:
    """A sort key: "Session 2" before "Session 10", ignoring case."""
    return [
        (0, int(part)) if part.isdigit() else (1, part)
        for part in re.split(r"(\d+)", name.casefold())
        if part
    ]


def recaps(db: sqlite3.Connection, campaign_id: int) -> list[Recap]:
    """The campaign's session recaps, in session order (by the number in the name, then id)."""
    rows = db.execute(
        "SELECT id, name FROM lore_entries WHERE campaign_id = ? AND type = 'recap'",
        (campaign_id,),
    ).fetchall()
    found = [Recap(id=row["id"], name=row["name"]) for row in rows]
    return sorted(found, key=lambda recap: (name_order(recap.name), recap.id))


@router.get("/campaigns/{campaign_id}/recaps", responses=NOT_FOUND)
def list_recaps(campaign_id: int, db: Db) -> RecapList:
    """The campaign's session recaps, for Recap to prep's picker."""
    fetch(db, campaign_id)
    return RecapList(recaps=recaps(db, campaign_id))


def recap_entry(db: sqlite3.Connection, recap: Recap, budget: int) -> RetrievedEntry | None:
    """A recap as lore: its chunks in order, as many as fit `budget` (at least its
    heading and one chunk, or None when not even that fits)."""
    row = db.execute(
        "SELECT dm_only, vault_file FROM lore_entries WHERE id = ?", (recap.id,)
    ).fetchone()
    chunks = db.execute(
        "SELECT id, position, heading, text FROM lore_chunks WHERE entry_id = ? ORDER BY position",
        (recap.id,),
    ).fetchall()
    left = budget - entry_heading_tokens(recap.name, "recap")
    kept: list[RetrievedChunk] = []
    for chunk in chunks:
        cost = chunk_tokens(chunk["heading"], chunk["text"])
        if cost > left:
            break
        left -= cost
        kept.append(
            RetrievedChunk(chunk["id"], chunk["position"], chunk["heading"], chunk["text"], 1.0)
        )
    if not kept:
        return None
    return RetrievedEntry(
        id=recap.id,
        name=recap.name,
        type="recap",
        dm_only=bool(row["dm_only"]),
        score=1.0,
        reasons=[Reason("recap")],
        chunks=kept,
        vault_file=row["vault_file"],
    )


def entry_cost(entry: RetrievedEntry) -> int:
    """About how many tokens an entry takes in the prompt, heading and chunks included."""
    return entry_heading_tokens(entry.name, entry.type) + sum(
        chunk_tokens(chunk.heading, chunk.text) for chunk in entry.chunks
    )


def newest_recaps(db: sqlite3.Connection, campaign_id: int, budget: int) -> list[RetrievedEntry]:
    """The newest recaps that fit `budget` whole, oldest first. The newest one goes
    even if only part of it fits."""
    kept: list[RetrievedEntry] = []
    left = budget
    for recap in reversed(recaps(db, campaign_id)):
        entry = recap_entry(db, recap, left)
        whole = entry is not None and len(entry.chunks) == chunk_count(db, recap.id)
        if entry is None or (kept and not whole):
            break
        kept.append(entry)
        left -= entry_cost(entry)
        if not whole:
            break  # the newest, cut short: nothing older reads past it
    return kept[::-1]


def chunk_count(db: sqlite3.Connection, entry_id: int) -> int:
    """How many chunks an entry has in the search index."""
    return db.execute(
        "SELECT count(*) FROM lore_chunks WHERE entry_id = ?", (entry_id,)
    ).fetchone()[0]


# --- Checking a start -------------------------------------------------------------------


def invalid(message: str):
    """The 422 error for a Prep action request that doesn't fit the action."""
    return api_error(422, "invalid_prep_action", message)


def find_action(pack: Pack, start: PrepStart) -> PrepAction:
    """The action a start names, checked against its form."""
    action = pack.prep_action(start.action)
    if action is None:
        raise api_error(404, "prep_action_not_found", f'There\'s no Prep action "{start.action}".')
    if action.input is None and start.input:
        raise invalid(f"{action.label} takes no input.")
    if action.input is not None and action.input.required and not start.input.strip():
        raise invalid(f"{action.label} needs an answer to “{action.input.label}”.")
    if action.choices and start.choice not in action.choices:
        raise invalid(f"{action.label} needs one of: {', '.join(action.choices)}.")
    if not action.choices and start.choice is not None:
        raise invalid(f"{action.label} takes no choice.")
    if action.lore != "recap" and start.recap_id is not None:
        raise invalid(f"{action.label} doesn't use a picked recap.")
    return action


def picked_recap(db: sqlite3.Connection, campaign_id: int, recap_id: int | None) -> Recap:
    """The recap a recap action reads: the one asked for, or the latest. None to read, or an unknown
    id, is a 404."""
    found = recaps(db, campaign_id)
    if recap_id is None and found:
        return found[-1]
    match = next((recap for recap in found if recap.id == recap_id), None)
    if match is None:
        message = (
            "This campaign has no session recaps yet."
            if not found
            else f"There's no session recap {recap_id} here."
        )
        raise api_error(404, "recap_not_found", message)
    return match


def check_recaps(
    db_path: Path, campaign_id: int, action: PrepAction, start: PrepStart
) -> Recap | None:
    """Before the reply starts: the picked recap, or a 404 when the action reads
    recaps and the campaign has none."""
    if action.lore == "search":
        return None
    connection = connect(db_path)
    try:
        if action.lore == "recap":
            return picked_recap(connection, campaign_id, start.recap_id)
        if not recaps(connection, campaign_id):
            raise api_error(404, "recap_not_found", "This campaign has no session recaps yet.")
        return None
    finally:
        connection.close()


# --- The request --------------------------------------------------------------------------


def detail(action: PrepAction, start: PrepStart, recap: Recap | None) -> str:
    """What the DM gave, as the label shows it."""
    if recap is not None:
        return recap.name
    text = re.sub(r"\s+", " ", start.input).strip()
    if start.choice:
        return f"{start.choice}: {text}" if text else start.choice
    return text


def action_label(action: PrepAction, start: PrepStart, recap: Recap | None = None) -> str:
    """How the start shows as the DM's turn: "🎲 Consequences — they burned it"."""
    title = f"{action.icon} {action.label}".strip()
    shown = detail(action, start, recap)
    return f"{title} — {shown}" if shown else title


def action_request(
    pack: Pack, action: PrepAction, campaign: Campaign, start: PrepStart, retrieval: Retrieval
) -> str:
    """The DM's message the action sends: its template, filled."""
    template = pack.template(action.template)
    values = {
        "input": start.input.strip() or NO_INPUT,
        "choice": start.choice or "",
        "campaign": campaign.name,
        "lore": lore_section(retrieval.entries) if retrieval.entries else "(none found)",
    }
    return template.fill(**{slot: values[slot] for slot in template.slots})


def action_messages(
    pack: Pack,
    action: PrepAction,
    campaign: Campaign,
    start: PrepStart,
    retrieval: Retrieval,
    num_ctx: int,
) -> tuple[str, list[Message]]:
    """The DM's message and what the model is sent, as the chat builds it under
    the Prep persona. A template that places {lore} itself gets the lore there."""
    request = action_request(pack, action, campaign, start, retrieval)
    in_system = None if "lore" in pack.template(action.template).slots else retrieval
    history = [ChatMessage(role="user", content=request)]
    return request, build_messages(history, campaign, in_system, num_ctx)


async def action_lore(
    db_path: Path,
    pack: Pack,
    action: PrepAction,
    campaign: Campaign,
    start: PrepStart,
    recap: Recap | None,
    embedder: EmbedModel,
    settings: Settings,
    num_ctx: int,
    focus_file: str | None = None,
) -> Retrieval:
    """The lore for an action, to fit Prep's context window. An action that searches
    puts the note open in Obsidian first; one built from recaps ignores it. The eval
    set calls this directly, as it does the chat's."""
    template = pack.template(action.template)
    budget = lore_budget(
        campaign,
        [ChatMessage(role="user", content=template.text + start.input)],
        num_ctx,
        pack.persona("prep"),
    )
    if action.lore == "search":
        query = " ".join(part for part in (start.choice, start.input.strip()) if part)
        return await reply_lore(
            db_path,
            campaign,
            [Message("user", query or action.label)],
            embedder,
            settings,
            budget,
            "prep action",
            focus_file,
        )
    connection = connect(db_path)
    try:
        if action.lore == "recaps":
            return Retrieval(entries=newest_recaps(connection, campaign.id, budget))
        assert recap is not None  # check_recaps picked it
        entry = recap_entry(connection, recap, budget)
        return Retrieval(entries=[entry] if entry else [])
    finally:
        connection.close()
