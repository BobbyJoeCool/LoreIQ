"""Live days in the chat history (step 5.4).

A day of play is a run of a campaign's Live cards with no gap longer than
quick.DAY_GAP (D135); quick.save_card puts each card in its day. The History
screen lists days next to chats and opens one read-only, every card included,
cleared or not (D137).

A day has no title while it's still going; the app shows "Live — <date>". Once
it's over, listing the days has the Prep model title it from its cards, in the
background (D136): nothing loads the Prep model during play. A failed or
unusable answer leaves it untitled, to try again the next time.

On the Mac, the DM can rename a day, which the model then leaves alone, or
delete it with all its cards, including any still on the Live screen (step 5.5).
"""

import logging
import sqlite3
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from loreiq_core.access import MAC_ONLY, require_mac
from loreiq_core.campaigns import fetch
from loreiq_core.db import connect, get_db, utc_now
from loreiq_core.errors import api_error
from loreiq_core.model_settings import ModeConfig, request_config
from loreiq_core.models import ChatModel
from loreiq_core.pack import Pack, active_pack
from loreiq_core.quick import DAY_GAP, LiveCard, card_from_row, stamp
from loreiq_core.titles import TitleChange, ask_for_title, save_title

logger = logging.getLogger(__name__)

router = APIRouter(tags=["history"])
Db = Annotated[sqlite3.Connection, Depends(get_db)]

# How much of each card the title model reads, and of the day in all.
CARD_CHARS = 300
DAY_CHARS = 1500


class LiveDaySummary(BaseModel):
    id: int
    title: str | None = Field(description="Null until the model titles the day, once it's over")
    started_at: str = Field(description="Its first card")
    updated_at: str = Field(description="Its newest card")
    card_count: int


class LiveDayList(BaseModel):
    days: list[LiveDaySummary] = Field(description="Newest activity first")


class LiveDay(LiveDaySummary):
    cards: list[LiveCard] = Field(description="Oldest first, cleared ones included")


class LiveDayErrorDetail(BaseModel):
    code: Literal["campaign_not_found", "live_day_not_found"]
    message: str


class LiveDayErrorResponse(BaseModel):
    detail: LiveDayErrorDetail


NOT_FOUND = {
    404: {"model": LiveDayErrorResponse, "description": "No such campaign, or no such day in it"}
}

SUMMARY = (
    "SELECT d.id, d.title, d.started_at, d.updated_at, COUNT(c.id) AS card_count"
    " FROM live_days d JOIN live_cards c ON c.day_id = d.id"
)


def live_day_not_found(day_id: int):
    """The 404 error for a Live day that isn't in this campaign."""
    return api_error(404, "live_day_not_found", f"There's no Live day {day_id} here.")


def summary_of(db: sqlite3.Connection, campaign_id: int, day_id: int) -> LiveDaySummary:
    """A Live day's title, card count and times, or the 404 error."""
    row = db.execute(
        f"{SUMMARY} WHERE d.campaign_id = ? AND d.id = ? GROUP BY d.id", (campaign_id, day_id)
    ).fetchone()
    if row is None:
        raise live_day_not_found(day_id)
    return LiveDaySummary(**dict(row))


def is_over(updated_at: str, now: str) -> bool:
    """Whether a day whose last card is from updated_at has ended by now (no card for longer than
    DAY_GAP)."""
    return stamp(now) - stamp(updated_at) > DAY_GAP


def day_title_input(cards: list[tuple[str, str, str]]) -> str:
    """The title template's {input} for a day: each card's button label, the DM's
    context and the start of its reply, within DAY_CHARS."""
    lines = ["During a game, the DM tapped these quick buttons:"]
    used = len(lines[0])
    for label, context, reply in cards:
        reply = " ".join(reply.split())
        if len(reply) > CARD_CHARS:
            reply = reply[:CARD_CHARS].rstrip() + "…"
        asked = f"{label}: {context}" if context.strip() else label
        line = f"\n- {asked}\n  {reply}"
        if used + len(line) > DAY_CHARS and len(lines) > 1:
            break
        lines.append(line)
        used += len(line)
    return "".join(lines)


async def write_day_title(
    db_path: Path, chat_model: ChatModel, config: ModeConfig, pack: Pack, day_id: int
) -> None:
    """Title a finished day from its cards; saved only while it has no title."""
    connection = connect(db_path)
    try:
        rows = connection.execute(
            "SELECT button, input, reply FROM live_cards WHERE day_id = ? ORDER BY id",
            (day_id,),
        ).fetchall()
    except sqlite3.Error:
        logger.exception("couldn't read the cards of live day %d", day_id)
        return
    finally:
        connection.close()
    if not rows:
        return
    cards = []
    for row in rows:
        button = pack.quick_button(row["button"])
        cards.append((button.label if button else row["button"], row["input"], row["reply"]))
    what = f"live day {day_id}"
    title = await ask_for_title(chat_model, config, pack, day_title_input(cards), what)
    if title is not None:
        save_title(
            db_path,
            "UPDATE live_days SET title = ? WHERE id = ? AND title IS NULL",
            (title, day_id),
            what,
        )


def start_day_titles(request: Request, days: list[LiveDaySummary]) -> None:
    """Have the Prep model title each finished, untitled day, in the background."""
    now = utc_now()
    waiting = [day for day in days if day.title is None and is_over(day.updated_at, now)]
    if not waiting:
        return
    try:
        config = request_config("prep", request)
    except sqlite3.Error:
        logger.exception("couldn't read the Prep model's settings for a title")
        return
    writer = request.app.state.title_writer
    for day in waiting:
        writer.start(
            write_day_title(
                request.app.state.db_path,
                request.app.state.chat_model,
                config,
                active_pack(),
                day.id,
            ),
            key=f"live-day-{day.id}",
        )


@router.get("/campaigns/{campaign_id}/live-days", responses=NOT_FOUND)
async def list_days(campaign_id: int, request: Request, db: Db) -> LiveDayList:
    """The campaign's days of Live play, newest activity first. Finished days
    without a title get one written in the background."""
    fetch(db, campaign_id)
    rows = db.execute(
        f"{SUMMARY} WHERE d.campaign_id = ? GROUP BY d.id ORDER BY d.updated_at DESC, d.id DESC",
        (campaign_id,),
    ).fetchall()
    days = [LiveDaySummary(**dict(row)) for row in rows]
    start_day_titles(request, days)
    return LiveDayList(days=days)


@router.get("/campaigns/{campaign_id}/live-days/{day_id}", responses=NOT_FOUND)
def get_day(campaign_id: int, day_id: int, db: Db) -> LiveDay:
    """One day of Live play with all its cards, oldest first."""
    fetch(db, campaign_id)
    summary = summary_of(db, campaign_id, day_id)
    cards = db.execute(
        "SELECT id, button, input, reply, state, sources, created_at FROM live_cards"
        " WHERE day_id = ? ORDER BY id",
        (day_id,),
    ).fetchall()
    return LiveDay(**summary.model_dump(), cards=[card_from_row(card) for card in cards])


@router.patch("/campaigns/{campaign_id}/live-days/{day_id}", responses=NOT_FOUND | MAC_ONLY)
def rename_day(
    campaign_id: int, day_id: int, body: TitleChange, request: Request, db: Db
) -> LiveDaySummary:
    """Give a day the DM's own title; the Prep model never replaces it. A day
    still going keeps going: its last card's time is left as it was."""
    require_mac(request)
    fetch(db, campaign_id)
    cursor = db.execute(
        "UPDATE live_days SET title = ? WHERE id = ? AND campaign_id = ?",
        (body.title, day_id, campaign_id),
    )
    if cursor.rowcount == 0:
        raise live_day_not_found(day_id)
    db.commit()
    return summary_of(db, campaign_id, day_id)


@router.delete(
    "/campaigns/{campaign_id}/live-days/{day_id}",
    status_code=204,
    responses=NOT_FOUND | MAC_ONLY,
)
def delete_day(campaign_id: int, day_id: int, request: Request, db: Db) -> Response:
    """Delete a day and all its cards, those still on the Live screen included.
    After deleting the day still going, the next tap starts a new one."""
    require_mac(request)
    fetch(db, campaign_id)
    cursor = db.execute(
        "DELETE FROM live_days WHERE id = ? AND campaign_id = ?", (day_id, campaign_id)
    )
    if cursor.rowcount == 0:
        raise live_day_not_found(day_id)
    db.commit()
    return Response(status_code=204)
