"""The Co-DM's replies: a conversation, sent to the model with the persona, the
campaign and the lore found for the latest message as its system message, and
streamed back as events. The chat route itself (POST /api/campaigns/{id}/chat),
which saves each conversation, is in conversations.py; the quick buttons in
quick.py share the machinery here.

A reply streams as JSON Lines, one event per line, starting with the lore the
reply was given (an empty list when none was found):

    {"type": "sources", "entries": [{"id": 3, "name": "Borin Ironhand", ...}]}
    {"type": "token", "text": "Here"}
    {"type": "token", "text": " are three"}
    {"type": "done"}

or, if the model fails partway through, an error event that ends the stream.

Once a streamed response starts, its 200 status is already sent. So the
open_reply dependency waits for the model's first piece *before* the response
starts: the common failures (Ollama not running, model not pulled) become a
normal 503 instead of an error buried in a 200 stream.
"""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

import anyio
from fastapi import HTTPException, Request
from pydantic import BaseModel, Field, field_validator, model_validator

from loreiq_core.campaigns import Campaign, fetch
from loreiq_core.db import connect
from loreiq_core.hailiq import HailIQError
from loreiq_core.model_settings import ModeConfig, missing_message
from loreiq_core.models import (
    ChatModel,
    EmbedModel,
    Message,
    ModelError,
    ModelNotFound,
    ModelUnavailable,
)
from loreiq_core.pack import active_pack
from loreiq_core.prompt import LORE_INTRO, build_system_prompt
from loreiq_core.replies import Answer
from loreiq_core.retrieve import LORE_BUDGET, ReasonKind, Retrieval, estimate_tokens, find_lore
from loreiq_core.settings import Settings

MAX_USER_MESSAGE = 4000
# Only the most recent turns go to the model, and only as many as fit its context
# window beside the system message (persona, campaign, lore). Old turns matter least.
MAX_HISTORY = 20
REPLY_ROOM = 1024  # tokens of the context window kept free for the reply

# How often to check whether the browser left while waiting for the first token.
DISCONNECT_POLL_SECONDS = 0.2

logger = logging.getLogger(__name__)


def persona() -> str:
    """The active pack's persona for the chat, which is Prep mode."""
    return active_pack().persona("prep")


# --- Request ----------------------------------------------------------------------


class ChatMessage(BaseModel):
    # No "system": the persona belongs to the core, and the client can't send or replace it.
    role: Literal["user", "assistant"]
    content: str


def check_user_message(content: str) -> str:
    """The chat's rules for a message from the DM."""
    if not content.strip():
        raise ValueError("User messages can't be empty.")
    if len(content) > MAX_USER_MESSAGE:
        raise ValueError(f"User messages can be at most {MAX_USER_MESSAGE} characters.")
    return content


class ChatHistory(BaseModel):
    """A whole conversation, checked by the chat's rules. The eval set's Prep cases
    are checked with it."""

    messages: list[ChatMessage] = Field(min_length=1)

    @field_validator("messages")
    @classmethod
    def check_user_messages(cls, messages: list[ChatMessage]) -> list[ChatMessage]:
        """Check each of the DM's messages (not empty, not too long)."""
        for message in messages:
            if message.role == "user":
                check_user_message(message.content)
        return messages

    @model_validator(mode="after")
    def check_last_is_user(self) -> "ChatHistory":
        """Refuse a history that doesn't end with the DM's message: that's what gets answered."""
        if self.messages[-1].role != "user":
            raise ValueError("The last message has to be from the user.")
        return self


# --- Events and errors ----------------------------------------------------------------

ErrorCode = Literal["ollama_unavailable", "model_not_found", "ollama_error", "hailiq_error"]


class TokenEvent(BaseModel):
    type: Literal["token"] = "token"
    text: str


class SourceReason(BaseModel):
    kind: ReasonKind
    via: str | None = Field(default=None, description='For "linked": the entry linking here')


# The note open in Obsidian, sent by the plugin: a vault path, as lore entries keep it.
MAX_FOCUS_FILE = 1024


def focus_field():
    """The `focus_file` request field shared by the chat and the quick buttons."""
    return Field(
        default=None,
        max_length=MAX_FOCUS_FILE,
        description="The note open in Obsidian, as a path in the vault: its entry goes first in"
        " the lore, under the usual DM-only and size rules. A path matching no entry is ignored",
    )


class Source(BaseModel):
    id: int
    name: str
    type: str
    dm_only: bool
    score: float = Field(description="Its best chunk's retrieval score: higher is better")
    reasons: list[SourceReason]
    vault_file: str | None = Field(
        default=None,
        description="Its note's path in the Obsidian vault; null for an entry written in LoreIQ"
        " (and in sources saved before v1.1.0)",
    )


class SourcesEvent(BaseModel):
    type: Literal["sources"] = "sources"
    entries: list[Source] = Field(description="The lore the reply was given, best first")
    search_note: str | None = Field(
        default=None, description="Why vector search was left out, when it was"
    )
    # Here and not in an event of its own: LoreIQ v1.1's clients refuse a stream with an
    # event they don't know, but ignore a new field. It's also saved with the reply.
    answer: Answer | None = Field(
        default=None,
        description="Who wrote the reply; null in replies saved before v1.2",
    )


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    code: ErrorCode
    message: str


ChatEvent = Annotated[
    SourcesEvent | TokenEvent | DoneEvent | ErrorEvent, Field(discriminator="type")
]


class ErrorDetail(BaseModel):
    code: ErrorCode
    message: str


class ErrorResponse(BaseModel):
    detail: ErrorDetail


def error_code(error: ModelError) -> ErrorCode:
    """The API's error code for a model failure: Ollama unreachable, model missing, another
    Ollama error, or HailIQ breaking off partway."""
    if isinstance(error, HailIQError):
        return "hailiq_error"
    if isinstance(error, ModelUnavailable):
        return "ollama_unavailable"
    if isinstance(error, ModelNotFound):
        return "model_not_found"
    return "ollama_error"


# --- Endpoint ---------------------------------------------------------------------------


def build_messages(
    history: Sequence[ChatMessage],
    campaign: Campaign,
    retrieval: Retrieval | None = None,
    num_ctx: int | None = None,
) -> list[Message]:
    """The system message (persona, campaign, lore), then the most recent turns:
    as many as fit in `num_ctx` beside it, with REPLY_ROOM left for the reply. The
    latest message always goes, even alone over the limit."""
    lore = retrieval.entries if retrieval else []
    system = Message("system", build_system_prompt(persona(), campaign, lore))
    recent = list(history[-MAX_HISTORY:])
    if num_ctx is not None:
        room = num_ctx - REPLY_ROOM - estimate_tokens(system.content)
        kept: list[ChatMessage] = []
        for message in reversed(recent):
            cost = estimate_tokens(message.content)
            if kept and cost > room:
                break
            kept.append(message)
            room -= cost
        recent = kept[::-1]
    return [system] + [Message(m.role, m.content) for m in recent]


def lore_budget(
    campaign: Campaign,
    history: Sequence[ChatMessage],
    num_ctx: int,
    persona_text: str | None = None,
) -> int:
    """Tokens of lore that fit: LORE_BUDGET, or less when the context window can't
    hold it beside the persona (Prep's unless given), the campaign, the latest
    message and the reply."""
    room = num_ctx - REPLY_ROOM
    room -= estimate_tokens(build_system_prompt(persona_text or persona(), campaign))
    room -= estimate_tokens(f"\n\n{LORE_INTRO}\n\n")
    room -= estimate_tokens(history[-1].content)
    return max(0, min(LORE_BUDGET, room))


async def lore_for(
    campaign: Campaign,
    history: Sequence[ChatMessage],
    request: Request,
    chat_model: ChatModel,
    num_ctx: int,
    focus_file: str | None = None,
) -> Retrieval:
    """The lore for the conversation's latest message, as the request's app finds it."""
    return await chat_lore(
        request.app.state.db_path,
        campaign,
        history,
        chat_model,  # Ollama's client embeds too
        request.app.state.settings,
        num_ctx,
        focus_file,
    )


async def chat_lore(
    db_path: Path,
    campaign: Campaign,
    history: Sequence[ChatMessage],
    embedder: EmbedModel,
    settings: Settings,
    num_ctx: int,
    focus_file: str | None = None,
) -> Retrieval:
    """The lore for the conversation's latest message, to fit Prep's context window
    (`num_ctx`), with the note open in Obsidian first if given. The eval set calls
    this directly, so it measures exactly what the chat sends."""
    return await reply_lore(
        db_path,
        campaign,
        [Message(m.role, m.content) for m in history],
        embedder,
        settings,
        lore_budget(campaign, history, num_ctx),
        "chat",
        focus_file,
    )


async def reply_lore(
    db_path: Path,
    campaign: Campaign,
    query: Sequence[Message],
    embedder: EmbedModel,
    settings: Settings,
    budget: int,
    what: str,
    focus_file: str | None = None,
) -> Retrieval:
    """The lore for a reply, found from `query`, with the note open in Obsidian
    (`focus_file`) first. On a connection of its own, closed before the reply
    streams (see chat_campaign)."""
    connection = connect(db_path)
    try:
        found = await find_lore(
            connection,
            campaign.id,
            query,
            embedder,
            settings.embed_model,
            budget=budget,
            focus_file=focus_file,
        )
    finally:
        connection.close()
    logger.info(
        "%s lore: %d entries%s",
        what,
        len(found.entries),
        f" (keyword only: {found.vector_problem})" if found.vector_problem else "",
    )
    return found


def sources_event(retrieval: Retrieval, answer: Answer | None = None) -> SourcesEvent:
    """The sources event a reply starts with: the lore it was given, why each entry was picked,
    why meaning search was left out, if it was, and who is answering."""
    return SourcesEvent(
        entries=[
            Source(
                id=entry.id,
                name=entry.name,
                type=entry.type,
                dm_only=entry.dm_only,
                score=entry.score,
                reasons=[SourceReason(kind=r.kind, via=r.via) for r in entry.reasons],
                vault_file=entry.vault_file,
            )
            for entry in retrieval.entries
        ],
        search_note=retrieval.vector_problem,
        answer=answer,
    )


def chat_campaign(campaign_id: int, request: Request) -> Campaign:
    """The campaign being chatted in, or a 404 before the reply starts. Read on a
    connection of its own, closed at once: a request-long connection would stay
    open (holding a read snapshot) for as long as the reply streams."""
    connection = connect(request.app.state.db_path)
    try:
        return fetch(connection, campaign_id)
    finally:
        connection.close()


@dataclass
class OpenReply:
    sources: SourcesEvent
    first: str | None
    rest: AsyncIterator[str]


async def start_reply(
    request: Request,
    config: ModeConfig,
    find: Callable[[], Awaitable[Retrieval]],
    build: Callable[[Retrieval], list[Message]],
) -> OpenReply:
    """Find the lore, start the reply and wait for its first piece, so the common
    failures become a 503 before any response is sent. Shared by the chat, the quick
    buttons and the plugin's requests, each with its mode's provider, model and
    options. A 503 after HailIQ failed too gives both reasons."""
    retrieval: Retrieval | None = None
    stream: AsyncIterator[str] | None = None
    started = False
    first: str | None = None
    failure: ModelError | None = None
    answer: Answer | None = None

    def keep_answer(found: Answer) -> None:
        """Remember who is answering, and why Ollama stepped in if it did."""
        nonlocal answer
        answer = found

    async def cancel_on_disconnect(scope: anyio.CancelScope) -> None:
        # The streaming response watches for this once it starts; until then,
        # nothing would notice the user pressing Stop while the model loads.
        """Cancel the scope once the client goes away, so Stop works while the model is still
        loading."""
        while not await request.is_disconnected():
            await anyio.sleep(DISCONNECT_POLL_SECONDS)
        scope.cancel()

    async with anyio.create_task_group() as group:
        group.start_soon(cancel_on_disconnect, group.cancel_scope)
        try:
            # Inside the scope, so Stop also cancels the question's embedding.
            retrieval = await find()
            stream = request.app.state.replies.stream(
                config, build(retrieval), on_answer=keep_answer
            )
            first = await anext(stream)
            started = True
        except StopAsyncIteration:
            started = True
        except ModelError as error:
            failure = error
        finally:
            group.cancel_scope.cancel()

    if started:
        assert retrieval is not None and stream is not None
        return OpenReply(sources_event(retrieval, answer), first, stream)
    if stream is not None:
        await stream.aclose()
    if failure is not None:
        message = (
            missing_message(config.mode, failure.model)
            if isinstance(failure, ModelNotFound)
            else str(failure)
        )
        code = error_code(failure)
        if answer is not None and answer.fallback is not None:
            # A code of its own, or the apps would show their usual "can't reach Ollama"
            # line and drop HailIQ's reason.
            code = "hailiq_error"
            message = f"{answer.fallback} Ollama couldn't answer either: {message}"
        detail = ErrorDetail(code=code, message=message)
        raise HTTPException(status_code=503, detail=detail.model_dump()) from failure
    # The browser left before the reply began, so nobody reads this response.
    logger.info("client left before the first token")
    raise HTTPException(status_code=499, detail="Client closed the request")
