"""Titles for saved chats (step 5.2).

A new conversation starts with its first message as the title, shortened
(`short_title`). Once its first reply is saved, the Prep model writes a better
one in the background (D128–D130): 3 to 6 words in sentence case, from the first
message and the first reply, using the active pack's `title` template. The
reply the DM is reading is never held up by it.

The model's title replaces the stand-in only if the stand-in is still there, so
a title the DM changed in the meantime stays. If the model fails, or the pack
has no `title` template, the stand-in stays.
"""

import asyncio
import logging
import re
import sqlite3
from dataclasses import replace
from pathlib import Path

from loreiq_core.db import connect
from loreiq_core.model_settings import ModeConfig
from loreiq_core.models import ChatModel, Message, ModelError
from loreiq_core.pack import Pack

logger = logging.getLogger(__name__)

# A title stops at a word break before this many characters.
MAX_TITLE = 60
# The model's title is a few words; this caps a model that rambles.
TITLE_TOKENS = 24
# How much of the first reply the model reads: the start says what it's about.
REPLY_CHARS = 1500
TEMPLATE = "title"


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


async def write_title(
    db_path: Path,
    chat_model: ChatModel,
    config: ModeConfig,
    pack: Pack,
    conversation_id: int,
    stand_in: str,
    asked: str,
    answered: str,
) -> None:
    """Ask the model for the conversation's title and save it over the stand-in."""
    template = pack.templates.get(TEMPLATE)
    if template is None:
        return
    prompt = template.fill(input=title_input(asked, answered))
    # Thinking would spend the few tokens before any title is written.
    options = replace(config.options(), num_predict=TITLE_TOKENS, think=False)
    try:
        pieces = [
            piece
            async for piece in chat_model.chat_stream(
                config.model, [Message("user", prompt)], options
            )
        ]
    except ModelError as error:
        logger.info("couldn't title conversation %d: %s", conversation_id, error)
        return
    title = clean_title("".join(pieces))
    if title is None:
        logger.info("the model gave conversation %d no usable title", conversation_id)
        return
    connection = connect(db_path)
    try:
        connection.execute(
            "UPDATE conversations SET title = ? WHERE id = ? AND title = ?",
            (title, conversation_id, stand_in),
        )
        connection.commit()
    except sqlite3.Error:
        logger.exception("couldn't save the title of conversation %d", conversation_id)
    finally:
        connection.close()


class TitleWriter:
    """Runs title jobs on the app's event loop, so no reply waits for one, and
    cancels any still running when the app shuts down."""

    def __init__(self) -> None:
        self.tasks: set[asyncio.Task[None]] = set()

    def start(self, job) -> None:
        task = asyncio.get_running_loop().create_task(job, name="chat-title")
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def wait(self) -> None:
        """Until every job started so far has finished (tests use it)."""
        while self.tasks:
            await asyncio.gather(*list(self.tasks), return_exceptions=True)

    async def stop(self) -> None:
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*list(self.tasks), return_exceptions=True)
