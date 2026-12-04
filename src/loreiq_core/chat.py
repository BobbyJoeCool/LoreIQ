"""POST /api/campaigns/{id}/chat: the conversation, sent to the model with the
persona and the campaign as its system message, and streamed back as events.

The reply streams as JSON Lines, one event per line:

    {"type": "token", "text": "Here"}
    {"type": "token", "text": " are three"}
    {"type": "done"}

or, if Ollama fails partway through, an error event that ends the stream.

Once a streamed response starts, its 200 status is already sent. So the
open_reply dependency waits for Ollama's first piece *before* the response
starts: the common failures (Ollama not running, model not pulled) become a
normal 503 instead of an error buried in a 200 stream.
"""

import logging
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from functools import cache
from importlib.resources import files
from typing import Annotated, Literal

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator, model_validator

from loreiq_core.campaigns import NOT_FOUND, Campaign, fetch
from loreiq_core.db import connect
from loreiq_core.models import (
    ChatModel,
    Message,
    ModelError,
    ModelNotFound,
    ModelUnavailable,
    get_chat_model,
)
from loreiq_core.prompt import build_system_prompt

router = APIRouter(tags=["chat"])

MAX_USER_MESSAGE = 4000
# Only the most recent turns go to the model: small models have limited context,
# and Phase 3 needs room in it for lore. Old turns matter least.
MAX_HISTORY = 20

# How often to check whether the browser left while waiting for the first token.
DISCONNECT_POLL_SECONDS = 0.2

logger = logging.getLogger(__name__)


@cache
def persona() -> str:
    """The CoDM pack's persona, shipped inside the package."""
    return files("loreiq_core.packs.codm").joinpath("persona.md").read_text(encoding="utf-8")


# --- Request ----------------------------------------------------------------------


class ChatMessage(BaseModel):
    # No "system": the persona belongs to the core, and the client can't send or replace it.
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1)

    @field_validator("messages")
    @classmethod
    def check_user_messages(cls, messages: list[ChatMessage]) -> list[ChatMessage]:
        for message in messages:
            if message.role != "user":
                continue
            if not message.content.strip():
                raise ValueError("User messages can't be empty.")
            if len(message.content) > MAX_USER_MESSAGE:
                raise ValueError(f"User messages can be at most {MAX_USER_MESSAGE} characters.")
        return messages

    @model_validator(mode="after")
    def check_last_is_user(self) -> "ChatRequest":
        if self.messages[-1].role != "user":
            raise ValueError("The last message has to be from the user.")
        return self


# --- Events and errors ----------------------------------------------------------------

ErrorCode = Literal["ollama_unavailable", "model_not_found", "ollama_error"]


class TokenEvent(BaseModel):
    type: Literal["token"] = "token"
    text: str


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    code: ErrorCode
    message: str


ChatEvent = Annotated[TokenEvent | DoneEvent | ErrorEvent, Field(discriminator="type")]


class ErrorDetail(BaseModel):
    code: ErrorCode
    message: str


class ErrorResponse(BaseModel):
    detail: ErrorDetail


def error_code(error: ModelError) -> ErrorCode:
    if isinstance(error, ModelUnavailable):
        return "ollama_unavailable"
    if isinstance(error, ModelNotFound):
        return "model_not_found"
    return "ollama_error"


# --- Endpoint ---------------------------------------------------------------------------


def build_messages(history: Sequence[ChatMessage], campaign: Campaign) -> list[Message]:
    """The system message (persona and campaign), then the most recent turns."""
    recent = history[-MAX_HISTORY:]
    system = Message("system", build_system_prompt(persona(), campaign))
    return [system] + [Message(m.role, m.content) for m in recent]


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
    first: str | None
    rest: AsyncIterator[str]


async def open_reply(
    body: ChatRequest,
    request: Request,
    campaign: Annotated[Campaign, Depends(chat_campaign)],
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> OpenReply:
    """Start the reply and wait for its first piece, before any response is sent."""
    stream = chat_model.chat_stream(
        request.app.state.settings.chat_model, build_messages(body.messages, campaign)
    )
    started = False
    first: str | None = None
    failure: ModelError | None = None

    async def cancel_on_disconnect(scope: anyio.CancelScope) -> None:
        # The streaming response watches for this once it starts; until then,
        # nothing would notice the user pressing Stop while the model loads.
        while not await request.is_disconnected():
            await anyio.sleep(DISCONNECT_POLL_SECONDS)
        scope.cancel()

    async with anyio.create_task_group() as group:
        group.start_soon(cancel_on_disconnect, group.cancel_scope)
        try:
            first = await anext(stream)
            started = True
        except StopAsyncIteration:
            started = True
        except ModelError as error:
            failure = error
        finally:
            group.cancel_scope.cancel()

    if started:
        return OpenReply(first, stream)
    await stream.aclose()
    if failure is not None:
        detail = ErrorDetail(code=error_code(failure), message=str(failure))
        raise HTTPException(status_code=503, detail=detail.model_dump()) from failure
    # The browser left before the reply began, so nobody reads this response.
    logger.info("chat client left before the first token")
    raise HTTPException(status_code=499, detail="Client closed the request")


@router.post(
    "/campaigns/{campaign_id}/chat",
    responses=NOT_FOUND
    | {503: {"model": ErrorResponse, "description": "Ollama failed before the reply began"}},
)
async def chat(reply: Annotated[OpenReply, Depends(open_reply)]) -> AsyncIterator[ChatEvent]:
    """Stream the Co-DM's reply. If the client disconnects (the user pressed Stop),
    the stream is closed, which closes the request to Ollama and stops generation."""
    try:
        if reply.first is not None:
            yield TokenEvent(text=reply.first)
        async for piece in reply.rest:
            yield TokenEvent(text=piece)
        yield DoneEvent()
    except ModelError as error:
        yield ErrorEvent(code=error_code(error), message=str(error))
    finally:
        await reply.rest.aclose()
