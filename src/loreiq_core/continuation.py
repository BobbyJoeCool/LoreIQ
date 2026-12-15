"""Continue here (v1.1.6, #112): the next lines of a note the DM is writing in Obsidian.

POST /api/campaigns/{id}/continue takes the text before the DM's cursor and streams
what comes next, as the chat streams a reply (sources, tokens, done; or an error).
It answers with Prep's model under the Prep persona, using the pack's `continue`
template, which asks for about a paragraph in the note's own voice. The lore is
found from the text, with the open note (`focus_file`) first.

Nothing is saved: the text goes into the DM's note, not History or the Live feed.
A pack without a `continue` template doesn't offer it (a 404).
"""

from collections.abc import AsyncIterator
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from loreiq_core.campaigns import Campaign
from loreiq_core.chat import (
    ChatEvent,
    ChatMessage,
    DoneEvent,
    ErrorEvent,
    ErrorResponse,
    OpenReply,
    TokenEvent,
    build_messages,
    chat_campaign,
    error_code,
    focus_field,
    lore_budget,
    reply_lore,
    start_reply,
)
from loreiq_core.errors import api_error
from loreiq_core.model_settings import request_config
from loreiq_core.models import ChatModel, Message, ModelError, get_chat_model
from loreiq_core.pack import Pack, active_pack
from loreiq_core.prompt import lore_section
from loreiq_core.quick import NO_INPUT, NO_NAMES
from loreiq_core.retrieve import Retrieval

router = APIRouter(tags=["prep"])

# The pack template it fills; optional, like `title`.
TEMPLATE = "continue"
# The most text before the cursor the endpoint takes. The plugin sends 2,000 characters.
MAX_TEXT = 4000


class ContinueRequest(BaseModel):
    text: str = Field(
        min_length=1,
        max_length=MAX_TEXT,
        description="The note's text before the cursor, which the reply continues",
    )
    focus_file: str | None = focus_field()


class ContinueErrorDetail(BaseModel):
    code: Literal["continue_not_offered", "campaign_not_found"]
    message: str


class ContinueErrorResponse(BaseModel):
    detail: ContinueErrorDetail


def continue_request(pack: Pack, campaign: Campaign, text: str, retrieval: Retrieval) -> str:
    """The DM's message: the pack's `continue` template with the note's text as {input}. A
    template that places {lore} itself gets it there; {names} and {choice} read as none."""
    template = pack.template(TEMPLATE)
    values = {
        "input": text,
        "campaign": campaign.name,
        "lore": lore_section(retrieval.entries) if retrieval.entries else "(none found)",
        "names": NO_NAMES,
        "choice": NO_INPUT,
    }
    return template.fill(**{slot: values[slot] for slot in template.slots})


def continue_messages(
    pack: Pack, campaign: Campaign, text: str, retrieval: Retrieval, num_ctx: int
) -> list[Message]:
    """The Prep persona, the campaign and the lore (unless the template places it), then the
    filled template as the DM's message."""
    in_system = None if "lore" in pack.template(TEMPLATE).slots else retrieval
    request = continue_request(pack, campaign, text, retrieval)
    return build_messages([ChatMessage(role="user", content=request)], campaign, in_system, num_ctx)


def continue_template(pack: Pack) -> None:
    """Refuse with a 404 when the pack has no `continue` template."""
    if TEMPLATE not in pack.templates:
        raise api_error(
            404, "continue_not_offered", "This campaign's pack doesn't offer Continue here."
        )


async def open_continuation(
    body: ContinueRequest,
    request: Request,
    campaign: Annotated[Campaign, Depends(chat_campaign)],
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> OpenReply:
    """Find the lore and start the reply before the response begins, so Ollama's failures are
    a 503."""
    pack = active_pack()
    continue_template(pack)
    config = request_config("prep", request)
    # Room for lore beside the template and the text, as a quick button's lore is measured.
    measure = [ChatMessage(role="user", content=pack.template(TEMPLATE).text + body.text)]

    return await start_reply(
        request,
        chat_model,
        config,
        lambda: reply_lore(
            request.app.state.db_path,
            campaign,
            [Message("user", body.text)],
            chat_model,
            request.app.state.settings,
            lore_budget(campaign, measure, config.num_ctx),
            "continue",
            body.focus_file,
        ),
        lambda retrieval: continue_messages(pack, campaign, body.text, retrieval, config.num_ctx),
    )


@router.post(
    "/campaigns/{campaign_id}/continue",
    responses={
        404: {
            "model": ContinueErrorResponse,
            "description": "No such campaign, or the pack doesn't offer it",
        },
        503: {"model": ErrorResponse, "description": "Ollama failed before the reply began"},
    },
)
async def continue_here(
    reply: Annotated[OpenReply, Depends(open_continuation)],
) -> AsyncIterator[ChatEvent]:
    """Stream the next lines of the DM's note. Nothing is saved."""
    try:
        yield reply.sources
        if reply.first is not None:
            yield TokenEvent(text=reply.first)
        async for piece in reply.rest:
            yield TokenEvent(text=piece)
        yield DoneEvent()
    except ModelError as error:
        yield ErrorEvent(code=error_code(error), message=str(error))
    finally:
        await reply.rest.aclose()
