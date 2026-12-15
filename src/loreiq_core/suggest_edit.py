"""Suggest an edit (v1.1.7, #113): the Co-DM's proposed rewrite of a note the DM has open in
Obsidian, which the DM approves change by change in the plugin.

POST /api/campaigns/{id}/suggest-edit takes the note's text (the whole file, or the DM's
selection) and what the DM wants changed, and streams the proposed new text as the chat
streams a reply (sources, tokens, done; or an error). It answers with Prep's model under the
Prep persona, using the pack's `suggest-edit` template, which gets the text as {note} and the
request as {input}. The lore is found from the request and the text, with the open note first.

The server only proposes. It never writes to the vault: the plugin shows a diff and applies
what the DM accepts through Obsidian. Nothing is saved, in History or anywhere else. A pack
without a `suggest-edit` template doesn't offer it (a 404).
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
from loreiq_core.pack import NOTE_TEMPLATE, Pack, active_pack
from loreiq_core.prompt import lore_section
from loreiq_core.quick import NO_INPUT, NO_NAMES
from loreiq_core.retrieve import Retrieval

router = APIRouter(tags=["prep"])

# The most text the endpoint takes. The plugin sends at most 6,000 characters (#113).
MAX_NOTE = 8000
MAX_REQUEST = 500


class SuggestEditRequest(BaseModel):
    note: str = Field(
        min_length=1,
        max_length=MAX_NOTE,
        description="The text to edit: the whole note, frontmatter included, or the DM's selection",
    )
    request: str = Field(
        min_length=1,
        max_length=MAX_REQUEST,
        description='What the DM wants changed, such as "add a rumor about the mayor"',
    )
    focus_file: str | None = focus_field()


class SuggestEditErrorDetail(BaseModel):
    code: Literal["edit_not_offered", "campaign_not_found"]
    message: str


class SuggestEditErrorResponse(BaseModel):
    detail: SuggestEditErrorDetail


def edit_request(
    pack: Pack, campaign: Campaign, body: SuggestEditRequest, retrieval: Retrieval
) -> str:
    """The DM's message: the `suggest-edit` template with the text as {note} and the request as
    {input}. A template that places {lore} itself gets it there; {names} and {choice} read as
    none."""
    template = pack.template(NOTE_TEMPLATE)
    values = {
        "note": body.note,
        "input": body.request.strip(),
        "campaign": campaign.name,
        "lore": lore_section(retrieval.entries) if retrieval.entries else "(none found)",
        "names": NO_NAMES,
        "choice": NO_INPUT,
    }
    return template.fill(**{slot: values[slot] for slot in template.slots})


def edit_messages(
    pack: Pack, campaign: Campaign, body: SuggestEditRequest, retrieval: Retrieval, num_ctx: int
) -> list[Message]:
    """The Prep persona, the campaign and the lore (unless the template places it), then the
    filled template as the DM's message."""
    in_system = None if "lore" in pack.template(NOTE_TEMPLATE).slots else retrieval
    request = edit_request(pack, campaign, body, retrieval)
    return build_messages([ChatMessage(role="user", content=request)], campaign, in_system, num_ctx)


async def open_edit(
    body: SuggestEditRequest,
    request: Request,
    campaign: Annotated[Campaign, Depends(chat_campaign)],
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> OpenReply:
    """Find the lore and start the proposal before the response begins, so Ollama's failures
    are a 503."""
    pack = active_pack()
    if NOTE_TEMPLATE not in pack.templates:
        raise api_error(
            404, "edit_not_offered", "This campaign's pack doesn't offer suggested edits."
        )
    config = request_config("prep", request)
    # Room for lore beside the template, the note and the request.
    text = pack.template(NOTE_TEMPLATE).text + body.note + body.request
    measure = [ChatMessage(role="user", content=text)]

    return await start_reply(
        request,
        chat_model,
        config,
        lambda: reply_lore(
            request.app.state.db_path,
            campaign,
            [Message("user", f"{body.request}\n\n{body.note}")],
            chat_model,
            request.app.state.settings,
            lore_budget(campaign, measure, config.num_ctx),
            "suggest-edit",
            body.focus_file,
        ),
        lambda retrieval: edit_messages(pack, campaign, body, retrieval, config.num_ctx),
    )


@router.post(
    "/campaigns/{campaign_id}/suggest-edit",
    responses={
        404: {
            "model": SuggestEditErrorResponse,
            "description": "No such campaign, or the pack doesn't offer it",
        },
        503: {"model": ErrorResponse, "description": "Ollama failed before the reply began"},
    },
)
async def suggest_edit(
    reply: Annotated[OpenReply, Depends(open_edit)],
) -> AsyncIterator[ChatEvent]:
    """Stream the proposed new text. Nothing is saved, and the vault is never written."""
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
