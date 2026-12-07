"""Saved Prep chats (Phase 5): the chat route, which saves every conversation, and
the routes that read them back.

POST /api/campaigns/{id}/chat sends one new message. With `conversation_id` it
continues that conversation, whose earlier turns the server reads from the
database; without one it starts a new conversation, which may open with
`earlier` turns (Expand on a Live card: the button's request and the card). The reply streams as in
chat.py, with one event first naming the conversation:

    {"type": "conversation", "id": 7}
    {"type": "sources", "entries": [...]}
    {"type": "token", "text": "Here"}
    ...

What gets saved follows what the chat screen shows (D123):

- A conversation is created once its first reply starts. A reply that never
  starts (Ollama down, the DM pressed Stop first) saves nothing.
- The DM's message and the reply are saved when the reply's stream ends: "done";
  "stopped" with the text so far; or "failed" partway, kept but never sent to
  the model again. A stop or a failure before any text saves nothing, since the
  chat screen puts the message back in the text box to try again (D127).
  A new conversation left with nothing saved is deleted again.
- Each conversation's title starts as its first message, shortened; once the
  first reply is saved, the Prep model writes a better one (titles.py).

GET /api/campaigns/{id}/conversations lists a campaign's chats, newest activity
first; /latest is the one the chat screen continues; /{conversation_id} reads one.
PATCH /{conversation_id} renames it and DELETE deletes it, on the Mac only (D118,
D121). A reply still streaming into a deleted conversation is dropped, not saved.
"""

import logging
import sqlite3
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field, field_validator, model_validator

from loreiq_core.access import MAC_ONLY, require_mac
from loreiq_core.campaigns import Campaign, fetch
from loreiq_core.chat import (
    MAX_HISTORY,
    MAX_USER_MESSAGE,
    ChatMessage,
    DoneEvent,
    ErrorEvent,
    ErrorResponse,
    OpenReply,
    SourcesEvent,
    TokenEvent,
    build_messages,
    chat_campaign,
    check_user_message,
    error_code,
    lore_for,
    start_reply,
)
from loreiq_core.db import connect, get_db, utc_now
from loreiq_core.errors import api_error
from loreiq_core.model_settings import request_config
from loreiq_core.models import ChatModel, ModelError, get_chat_model
from loreiq_core.pack import Mode, active_pack
from loreiq_core.titles import TitleChange, short_title, write_title

router = APIRouter(tags=["chat"])
logger = logging.getLogger(__name__)

Db = Annotated[sqlite3.Connection, Depends(get_db)]

ReplyState = Literal["done", "stopped", "failed"]


# --- Models ------------------------------------------------------------------------------


class EarlierTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str
    sources: SourcesEvent | None = Field(
        default=None, description="A reply's lore, kept with it in the saved chat"
    )

    @model_validator(mode="after")
    def check_turn(self) -> "EarlierTurn":
        if self.role == "user":
            check_user_message(self.content)
        return self


class ChatRequest(BaseModel):
    conversation_id: int | None = Field(
        default=None, description="The conversation to continue; none starts a new one"
    )
    earlier: list[EarlierTurn] = Field(
        default_factory=list,
        max_length=MAX_HISTORY,
        description="Turns a new conversation opens with, before the message (Expand on a"
        " Live card); only without conversation_id",
    )
    message: str = Field(description=f"The DM's message, at most {MAX_USER_MESSAGE} characters")
    mode: Mode = Field(
        default="prep",
        description="Whose model and options answer: Prep's (the chat's own) or Live's."
        " The persona is the chat's either way",
    )

    @field_validator("message")
    @classmethod
    def check_message(cls, message: str) -> str:
        return check_user_message(message)

    @model_validator(mode="after")
    def check_earlier(self) -> "ChatRequest":
        if self.earlier and self.conversation_id is not None:
            raise ValueError("Earlier turns can only start a new conversation.")
        return self

    def first_exchange(self, reply: str) -> tuple[str, str]:
        """A new conversation's first message from the DM and the reply to it:
        an Expand's opening turns, or this message and its reply."""
        asked = next((t.content for t in self.earlier if t.role == "user"), None)
        answered = next((t.content for t in self.earlier if t.role == "assistant"), None)
        if asked is not None and answered is not None:
            return asked, answered
        return asked or self.message, reply

    def title(self) -> str:
        """A new conversation's stand-in title: its first message from the DM, shortened."""
        first = next((turn.content for turn in self.earlier if turn.role == "user"), self.message)
        return short_title(first)


class ConversationEvent(BaseModel):
    type: Literal["conversation"] = "conversation"
    id: int = Field(description="The conversation this reply is saved in")


ChatStreamEvent = Annotated[
    ConversationEvent | SourcesEvent | TokenEvent | DoneEvent | ErrorEvent,
    Field(discriminator="type"),
]


class SavedMessage(BaseModel):
    id: int
    role: Literal["user", "assistant"]
    content: str
    state: ReplyState | None = Field(description="Replies only: how the reply ended")
    sources: SourcesEvent | None = Field(description="Replies only: the lore it was given")
    created_at: str


class ConversationSummary(BaseModel):
    id: int
    title: str
    created_at: str
    updated_at: str = Field(description="When its newest message was saved")


class ConversationList(BaseModel):
    conversations: list[ConversationSummary] = Field(description="Newest activity first")


class Conversation(ConversationSummary):
    messages: list[SavedMessage] = Field(description="Oldest first")


ConversationErrorCode = Literal["campaign_not_found", "conversation_not_found"]


class ConversationErrorDetail(BaseModel):
    code: ConversationErrorCode
    message: str


class ConversationErrorResponse(BaseModel):
    detail: ConversationErrorDetail


NOT_FOUND = {
    404: {
        "model": ConversationErrorResponse,
        "description": "No such campaign, or no such conversation in it",
    }
}


# --- Queries -----------------------------------------------------------------------------


def conversation_not_found(conversation_id: int):
    return api_error(
        404, "conversation_not_found", f"There's no conversation {conversation_id} here."
    )


def check_conversation(connection: sqlite3.Connection, campaign_id: int, conversation_id: int):
    """A 404 unless the conversation exists in this campaign."""
    row = connection.execute(
        "SELECT 1 FROM conversations WHERE id = ? AND campaign_id = ?",
        (conversation_id, campaign_id),
    ).fetchone()
    if row is None:
        raise conversation_not_found(conversation_id)


def saved_history(
    connection: sqlite3.Connection, campaign_id: int, conversation_id: int
) -> list[ChatMessage]:
    """A conversation's turns as the model sees them: failed replies and empty
    turns left out."""
    check_conversation(connection, campaign_id, conversation_id)
    rows = connection.execute(
        "SELECT role, content FROM conversation_messages WHERE conversation_id = ?"
        " AND (state IS NULL OR state != 'failed') AND trim(content) != '' ORDER BY id",
        (conversation_id,),
    ).fetchall()
    return [ChatMessage(role=row["role"], content=row["content"]) for row in rows]


# Conversations whose first reply is still streaming have no messages yet.
HAS_MESSAGES = "EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id)"


def summaries(connection: sqlite3.Connection, campaign_id: int, limit: int | None = None):
    rows = connection.execute(
        "SELECT id, title, created_at, updated_at FROM conversations c"
        f" WHERE campaign_id = ? AND {HAS_MESSAGES} ORDER BY updated_at DESC, id DESC LIMIT ?",
        (campaign_id, -1 if limit is None else limit),
    ).fetchall()
    return [ConversationSummary(**dict(row)) for row in rows]


def read_conversation(connection: sqlite3.Connection, conversation_id: int) -> Conversation:
    row = connection.execute(
        "SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?",
        (conversation_id,),
    ).fetchone()
    messages = connection.execute(
        "SELECT id, role, content, state, sources, created_at FROM conversation_messages"
        " WHERE conversation_id = ? ORDER BY id",
        (conversation_id,),
    ).fetchall()
    return Conversation(
        **dict(row),
        messages=[
            SavedMessage(
                id=m["id"],
                role=m["role"],
                content=m["content"],
                state=m["state"],
                sources=SourcesEvent.model_validate_json(m["sources"]) if m["sources"] else None,
                created_at=m["created_at"],
            )
            for m in messages
        ],
    )


# --- Saving --------------------------------------------------------------------------------


def open_conversation(db_path: Path, campaign_id: int, conversation_id: int | None, title: str):
    """The conversation a starting reply is saved in: the one named, or a new one.
    None if it (or its campaign) was deleted since the request came in."""
    connection = connect(db_path)
    try:
        if conversation_id is not None:
            row = connection.execute(
                "SELECT id FROM conversations WHERE id = ? AND campaign_id = ?",
                (conversation_id, campaign_id),
            ).fetchone()
            return row["id"] if row else None
        now = utc_now()
        cursor = connection.execute(
            "INSERT INTO conversations (campaign_id, title, created_at, updated_at)"
            " SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?)",
            (campaign_id, title, now, now, campaign_id),
        )
        connection.commit()
        return cursor.lastrowid if cursor.rowcount else None
    except sqlite3.Error:
        logger.exception("couldn't open a conversation in campaign %d", campaign_id)
        return None
    finally:
        connection.close()


NO_SOURCES = SourcesEvent(entries=[])


def save_turn(
    db_path: Path,
    conversation_id: int,
    message: str,
    asked_at: str,
    reply: tuple[str, ReplyState, SourcesEvent] | None,
    earlier: list[EarlierTurn] | None = None,
) -> None:
    """Save the turns a new conversation opens with, the DM's message and, unless
    None, the reply, in one transaction."""
    now = utc_now()
    connection = connect(db_path)
    try:
        exists = "WHERE EXISTS (SELECT 1 FROM conversations WHERE id = ?)"
        for turn in earlier or []:
            reply_turn = turn.role == "assistant"
            sources = (turn.sources or NO_SOURCES) if reply_turn else None
            connection.execute(
                "INSERT INTO conversation_messages"
                " (conversation_id, role, content, state, sources, created_at)"
                f" SELECT ?, ?, ?, ?, ?, ? {exists}",
                (
                    conversation_id,
                    turn.role,
                    turn.content,
                    "done" if reply_turn else None,
                    sources.model_dump_json(exclude={"type"}) if sources else None,
                    asked_at,
                    conversation_id,
                ),
            )
        connection.execute(
            "INSERT INTO conversation_messages (conversation_id, role, content, created_at)"
            f" SELECT ?, 'user', ?, ? {exists}",
            (conversation_id, message, asked_at, conversation_id),
        )
        if reply is not None:
            text, state, sources = reply
            connection.execute(
                "INSERT INTO conversation_messages"
                " (conversation_id, role, content, state, sources, created_at)"
                f" SELECT ?, 'assistant', ?, ?, ?, ? {exists}",
                (
                    conversation_id,
                    text,
                    state,
                    sources.model_dump_json(exclude={"type"}),
                    now,
                    conversation_id,
                ),
            )
        connection.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conversation_id)
        )
        connection.commit()
    except sqlite3.Error:
        # The reply already reached the DM; losing it from the history shouldn't break the stream.
        logger.exception("couldn't save a turn of conversation %d", conversation_id)
    finally:
        connection.close()


def drop_if_empty(db_path: Path, conversation_id: int) -> None:
    """Delete a conversation that ended up with nothing saved in it."""
    connection = connect(db_path)
    try:
        connection.execute(
            "DELETE FROM conversations AS c WHERE id = ? AND NOT " + HAS_MESSAGES,
            (conversation_id,),
        )
        connection.commit()
    except sqlite3.Error:
        logger.exception("couldn't drop empty conversation %d", conversation_id)
    finally:
        connection.close()


# --- The chat ------------------------------------------------------------------------------


@dataclass
class OpenChat:
    campaign: Campaign
    body: ChatRequest
    reply: OpenReply


async def open_chat(
    body: ChatRequest,
    request: Request,
    campaign: Annotated[Campaign, Depends(chat_campaign)],
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> OpenChat:
    """Read the conversation so far, find the lore, start the reply and wait for its
    first piece, before any response is sent."""
    history = [ChatMessage(role=turn.role, content=turn.content) for turn in body.earlier]
    if body.conversation_id is not None:
        # A connection of its own, closed before the reply streams (see chat_campaign).
        connection = connect(request.app.state.db_path)
        try:
            history = saved_history(connection, campaign.id, body.conversation_id)
        finally:
            connection.close()
    history.append(ChatMessage(role="user", content=body.message))
    config = request_config(body.mode, request)
    reply = await start_reply(
        request,
        chat_model,
        config,
        lambda: lore_for(campaign, history, request, chat_model, config.num_ctx),
        lambda retrieval: build_messages(history, campaign, retrieval, config.num_ctx),
    )
    return OpenChat(campaign, body, reply)


@router.post(
    "/campaigns/{campaign_id}/chat",
    responses=NOT_FOUND
    | {503: {"model": ErrorResponse, "description": "Ollama failed before the reply began"}},
)
async def chat(
    opened: Annotated[OpenChat, Depends(open_chat)], request: Request
) -> AsyncIterator[ChatStreamEvent]:
    """Stream the Co-DM's reply and save the turn when it ends. If the client
    disconnects (the user pressed Stop), the stream is closed, which closes the
    request to Ollama and stops generation; the reply so far is saved as stopped."""
    db_path = request.app.state.db_path
    body, reply = opened.body, opened.reply
    asked_at = utc_now()
    conversation_id = open_conversation(
        db_path, opened.campaign.id, body.conversation_id, body.title()
    )
    pieces: list[str] = []
    saved = False

    def save(state: ReplyState) -> None:
        nonlocal saved
        saved = True
        if conversation_id is None:
            return
        text = "".join(pieces)
        earlier = body.earlier if body.conversation_id is None else None
        if text:
            turn = (text, state, reply.sources)
            save_turn(db_path, conversation_id, body.message, asked_at, turn, earlier)
            if body.conversation_id is None and state != "failed":
                start_title(request, conversation_id, body, text)
        elif state == "done":
            # A finished reply with no text keeps the message alone. A stop or a
            # failure before any text keeps nothing: the chat screen puts the
            # message back in the box (D127).
            save_turn(db_path, conversation_id, body.message, asked_at, None, earlier)
        if body.conversation_id is None:
            drop_if_empty(db_path, conversation_id)

    try:
        if conversation_id is not None:
            yield ConversationEvent(id=conversation_id)
        yield reply.sources
        if reply.first is not None:
            pieces.append(reply.first)
            yield TokenEvent(text=reply.first)
        async for piece in reply.rest:
            pieces.append(piece)
            yield TokenEvent(text=piece)
        # Saved before "done", so a client that reloads then finds the reply.
        save("done")
        yield DoneEvent()
    except ModelError as error:
        save("failed")
        yield ErrorEvent(code=error_code(error), message=str(error))
    finally:
        if not saved:
            save("stopped")
        await reply.rest.aclose()


def start_title(request: Request, conversation_id: int, body: ChatRequest, reply: str) -> None:
    """Have the Prep model title a new conversation, in the background (D128)."""
    asked, answered = body.first_exchange(reply)
    try:
        config = request_config("prep", request)
    except sqlite3.Error:
        logger.exception("couldn't read the Prep model's settings for a title")
        return
    request.app.state.title_writer.start(
        write_title(
            request.app.state.db_path,
            request.app.state.chat_model,
            config,
            active_pack(),
            conversation_id,
            body.title(),
            asked,
            answered,
        )
    )


# --- Reading -------------------------------------------------------------------------------


@router.get("/campaigns/{campaign_id}/conversations", responses=NOT_FOUND)
def list_conversations(campaign_id: int, db: Db) -> ConversationList:
    """The campaign's saved chats, newest activity first."""
    fetch(db, campaign_id)
    return ConversationList(conversations=summaries(db, campaign_id))


@router.get("/campaigns/{campaign_id}/conversations/latest", responses=NOT_FOUND)
def latest_conversation(campaign_id: int, db: Db) -> Conversation | None:
    """The chat with the newest message, which the chat screen continues; null
    when the campaign has none."""
    fetch(db, campaign_id)
    found = summaries(db, campaign_id, limit=1)
    return read_conversation(db, found[0].id) if found else None


@router.get("/campaigns/{campaign_id}/conversations/{conversation_id}", responses=NOT_FOUND)
def get_conversation(campaign_id: int, conversation_id: int, db: Db) -> Conversation:
    """One saved chat with all its messages."""
    fetch(db, campaign_id)
    check_conversation(db, campaign_id, conversation_id)
    return read_conversation(db, conversation_id)


# --- Renaming and deleting ---------------------------------------------------------------


@router.patch(
    "/campaigns/{campaign_id}/conversations/{conversation_id}", responses=NOT_FOUND | MAC_ONLY
)
def rename_conversation(
    campaign_id: int, conversation_id: int, body: TitleChange, request: Request, db: Db
) -> ConversationSummary:
    """Give a chat the DM's own title; the Prep model's title never replaces it.
    Its last activity stays as it was, so renaming doesn't make it the current chat."""
    require_mac(request)
    fetch(db, campaign_id)
    cursor = db.execute(
        "UPDATE conversations SET title = ? WHERE id = ? AND campaign_id = ?",
        (body.title, conversation_id, campaign_id),
    )
    if cursor.rowcount == 0:
        raise conversation_not_found(conversation_id)
    db.commit()
    row = db.execute(
        "SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?",
        (conversation_id,),
    ).fetchone()
    return ConversationSummary(**dict(row))


@router.delete(
    "/campaigns/{campaign_id}/conversations/{conversation_id}",
    status_code=204,
    responses=NOT_FOUND | MAC_ONLY,
)
def delete_conversation(
    campaign_id: int, conversation_id: int, request: Request, db: Db
) -> Response:
    """Delete a chat and all its messages. If it was the current chat, the chat
    screen's next message starts a new one."""
    require_mac(request)
    fetch(db, campaign_id)
    cursor = db.execute(
        "DELETE FROM conversations WHERE id = ? AND campaign_id = ?",
        (conversation_id, campaign_id),
    )
    if cursor.rowcount == 0:
        raise conversation_not_found(conversation_id)
    db.commit()
    return Response(status_code=204)
