"""Titles for saved chats (step 5.2) and Live days (step 5.4).

A new conversation starts with its first message as the title, shortened
(`short_title`). Once its first reply is saved, the Prep model writes a better
one in the background (D128–D130): 3 to 6 words in sentence case, from the first
message and the first reply, using the active pack's `title` template. The
reply the DM is reading is never held up by it.

The model's title replaces the stand-in only if the stand-in is still there, so
a title the DM changed in the meantime stays. If the model fails, or the pack
has no `title` template, the stand-in stays.

On the Mac, the DM can rename a chat or a Live day (step 5.5): `TitleChange` is
the body both rename routes take.
"""

import asyncio
import logging
import re
import sqlite3
from dataclasses import replace
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, StringConstraints

from loreiq_core.db import connect
from loreiq_core.model_settings import ModeConfig
from loreiq_core.models import Message, ModelError
from loreiq_core.pack import Pack
from loreiq_core.replies import Replies, log_reason

logger = logging.getLogger(__name__)

# A title stops at a word break before this many characters.
MAX_TITLE = 60
# The model's title is a few words; this caps a model that rambles.
TITLE_TOKENS = 24
# How much of the first reply the model reads: the start says what it's about.
REPLY_CHARS = 1500
TEMPLATE = "title"
# The longest title the DM can give a chat or a Live day.
MAX_RENAMED_TITLE = 80


def short_title(text: str) -> str:
    """Text as a title: one line, cut at a word break if it's long."""
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= MAX_TITLE:
        return text
    cut = text[: MAX_TITLE - 1]
    space = cut.rfind(" ")
    if space > MAX_TITLE // 2:
        cut = cut[:space]
    return cut.rstrip(" .,;:-") + "…"


def one_line(value: object) -> object:
    """Whitespace runs, line breaks included, as one space, trimmed."""
    return re.sub(r"\s+", " ", value).strip() if isinstance(value, str) else value


RenamedTitle = Annotated[
    str,
    BeforeValidator(one_line),
    StringConstraints(min_length=1, max_length=MAX_RENAMED_TITLE),
]


class TitleChange(BaseModel):
    """A title the DM gives a chat or a Live day: one line of 1 to 80 characters,
    trimmed. The model never writes over it."""

    title: RenamedTitle


def title_input(asked: str, answered: str) -> str:
    """What the title template's {input} gets: the first exchange."""
    if len(answered) > REPLY_CHARS:
        answered = answered[:REPLY_CHARS].rstrip() + "…"
    return f"The DM asked:\n{asked.strip()}\n\nThe Co-DM answered:\n{answered.strip()}"


def clean_title(raw: str) -> str | None:
    """The model's answer as a title: its first line, without a "Title:" label,
    quotes, Markdown or ending punctuation. None when nothing usable is left."""
    line = next((line for line in raw.splitlines() if line.strip()), "")
    line = re.sub(r"^\s*(?:#+\s*)?(?:title\s*:\s*)?", "", line, flags=re.IGNORECASE)
    line = line.strip().strip("*_`\"'“”‘’ ")
    line = line.rstrip(".!?:;, ").strip("*_`\"'“”‘’ ")
    return short_title(line) or None


async def ask_for_title(
    replies: Replies, config: ModeConfig, pack: Pack, title_text: str, what: str
) -> str | None:
    """The model's title for `title_text` (the template's {input}), cleaned up; None
    when the pack has no `title` template, the model fails or its answer is unusable.
    `what` names the thing being titled, for the log."""
    template = pack.templates.get(TEMPLATE)
    if template is None:
        return None
    prompt = template.fill(input=title_text)
    # Thinking would spend the few tokens before any title is written.
    options = replace(config.options(), num_predict=TITLE_TOKENS, think=False)
    try:
        reply = await replies.start(config, [Message("user", prompt)], options)
        pieces = [reply.first or ""] + [piece async for piece in reply.rest]
    except ModelError as error:
        logger.info("couldn't title %s: %s", what, log_reason(error))
        return None
    title = clean_title("".join(pieces))
    if title is None:
        logger.info("the model gave %s no usable title", what)
    return title


def save_title(db_path: Path, sql: str, params: tuple, what: str) -> None:
    """Save a title; a database error is logged, not raised, since the chat is already saved."""
    connection = connect(db_path)
    try:
        connection.execute(sql, params)
        connection.commit()
    except sqlite3.Error:
        logger.exception("couldn't save the title of %s", what)
    finally:
        connection.close()


async def write_title(
    db_path: Path,
    replies: Replies,
    config: ModeConfig,
    pack: Pack,
    conversation_id: int,
    stand_in: str,
    asked: str,
    answered: str,
) -> None:
    """Ask the model for the conversation's title and save it over the stand-in."""
    what = f"conversation {conversation_id}"
    title = await ask_for_title(replies, config, pack, title_input(asked, answered), what)
    if title is None:
        return
    save_title(
        db_path,
        "UPDATE conversations SET title = ? WHERE id = ? AND title = ?",
        (title, conversation_id, stand_in),
        what,
    )


def log_crash(task: asyncio.Task[None]) -> None:
    """A job that raised is a bug: say so in the log, since nothing awaits it."""
    if not task.cancelled() and (error := task.exception()) is not None:
        logger.error("a title job failed", exc_info=error)


class TitleWriter:
    """Runs title jobs on the app's event loop, so no reply waits for one, and
    cancels any still running when the app shuts down."""

    def __init__(self) -> None:
        """No titles being written yet."""
        self.tasks: set[asyncio.Task[None]] = set()
        self.running: set[str] = set()

    def start(self, job, key: str | None = None) -> None:
        """Run `job` in the background. With a key, a job already running under the
        same key wins and this one is dropped (closed without running)."""
        if key is not None:
            if key in self.running:
                job.close()
                return
            self.running.add(key)
        task = asyncio.get_running_loop().create_task(job, name="chat-title")
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        task.add_done_callback(log_crash)
        if key is not None:
            task.add_done_callback(lambda _: self.running.discard(key))

    async def wait(self) -> None:
        """Until every job started so far has finished (tests use it)."""
        while self.tasks:
            await asyncio.gather(*list(self.tasks), return_exceptions=True)
            # Gathering only finished jobs doesn't pause, and a job leaves the set in a
            # callback: without a pause here that callback never runs and this spins.
            await asyncio.sleep(0)

    async def stop(self) -> None:
        """Cancel the titles still being written and wait for them."""
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*list(self.tasks), return_exceptions=True)
