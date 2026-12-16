"""Fill out a note from its template (#124): the Co-DM fills a note's empty headings and fields,
guided by the template's guide note, and the DM approves the result change by change in the
Obsidian plugin, as with a suggested edit.

POST /api/campaigns/{id}/fill-template takes the whole note, the template's name, its guide (if
the vault has one), the headings and fields still open, and anything else the DM asks for, and
streams the filled note as the chat streams a reply (sources, tokens, done; or an error). The
plugin finds the template, its guide and the open parts; the server only writes the prompt. It
answers with Prep's model under the Prep persona, using the pack's `fill-template` template:
the note as {note}, the guide as {guide}, the open parts as {open} and the DM's words as {input}.

The server only proposes. It never writes to the vault, and nothing is saved. A pack without a
`fill-template` template doesn't offer it (a 404).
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
from loreiq_core.pack import FILL_TEMPLATE, Pack, active_pack
from loreiq_core.prompt import lore_section
from loreiq_core.quick import NO_INPUT, NO_NAMES
from loreiq_core.retrieve import Retrieval
from loreiq_core.suggest_edit import MAX_NOTE, MAX_REQUEST

router = APIRouter(tags=["prep"])

# The most guide text, open parts, and characters in one open part's label.
MAX_GUIDE = 8000
MAX_OPEN = 100
MAX_LABEL = 200
MAX_NAME = 200


class FillTemplateRequest(BaseModel):
    note: str = Field(
        min_length=1, max_length=MAX_NOTE, description="The whole note, frontmatter included"
    )
    template: str = Field(
        min_length=1, max_length=MAX_NAME, description='The template\'s name, such as "Person"'
    )
    guide: str | None = Field(
        default=None,
        max_length=MAX_GUIDE,
        description="The template's guide note: what each heading and field holds; null if none",
    )
    open: list[Annotated[str, Field(min_length=1, max_length=MAX_LABEL)]] = Field(
        min_length=1,
        max_length=MAX_OPEN,
        description='The headings and fields still to fill, such as "### Backstory" or "Race"',
    )
    request: str | None = Field(
        default=None, max_length=MAX_REQUEST, description="Anything else the DM asks for"
    )
    focus_file: str | None = focus_field()


class FillTemplateErrorDetail(BaseModel):
    code: Literal["fill_not_offered", "campaign_not_found"]
    message: str


class FillTemplateErrorResponse(BaseModel):
    detail: FillTemplateErrorDetail


def guide_text(body: FillTemplateRequest) -> str:
    """The guide with the template's name, or a line saying there is none."""
    guide = (body.guide or "").strip()
    name = f'"{body.template}"'
    if not guide:
        return f"The DM's {name} template has no guide: go by its headings and fields."
    return f"The DM's guide to their {name} template, saying what each part holds:\n\n{guide}"


def fill_request(
    pack: Pack, campaign: Campaign, body: FillTemplateRequest, retrieval: Retrieval
) -> str:
    """The DM's message: the `fill-template` template with its slots filled. A template that
    places {lore} itself gets it there; {names} and {choice} read as none."""
    template = pack.template(FILL_TEMPLATE)
    values = {
        "note": body.note,
        "guide": guide_text(body),
        "open": "\n".join(f"- {label.strip()}" for label in body.open),
        "input": (body.request or "").strip() or NO_INPUT,
        "campaign": campaign.name,
        "lore": lore_section(retrieval.entries) if retrieval.entries else "(none found)",
        "names": NO_NAMES,
        "choice": NO_INPUT,
    }
    return template.fill(**{slot: values[slot] for slot in template.slots})


def fill_messages(
    pack: Pack, campaign: Campaign, body: FillTemplateRequest, retrieval: Retrieval, num_ctx: int
) -> list[Message]:
    """The Prep persona, the campaign and the lore (unless the template places it), then the
    filled template as the DM's message."""
    in_system = None if "lore" in pack.template(FILL_TEMPLATE).slots else retrieval
    request = fill_request(pack, campaign, body, retrieval)
    return build_messages([ChatMessage(role="user", content=request)], campaign, in_system, num_ctx)


async def open_fill(
    body: FillTemplateRequest,
    request: Request,
    campaign: Annotated[Campaign, Depends(chat_campaign)],
    chat_model: Annotated[ChatModel, Depends(get_chat_model)],
) -> OpenReply:
    """Find the lore and start the reply before the response begins, so Ollama's failures are
    a 503."""
    pack = active_pack()
    if FILL_TEMPLATE not in pack.templates:
        raise api_error(
            404, "fill_not_offered", "This campaign's pack doesn't offer filling out templates."
        )
    config = request_config("prep", request)
    # Room for lore beside the template, the note, the guide and the rest.
    text = "\n".join(
        [
            pack.template(FILL_TEMPLATE).text,
            body.note,
            body.guide or "",
            *body.open,
            body.request or "",
        ]
    )
    measure = [ChatMessage(role="user", content=text)]

    return await start_reply(
        request,
        chat_model,
        config,
        lambda: reply_lore(
            request.app.state.db_path,
            campaign,
            # The DM's instruction can name lore the note doesn't yet, so it's searched too.
            [Message("user", f"{body.request}\n\n{body.note}" if body.request else body.note)],
            chat_model,
            request.app.state.settings,
            lore_budget(campaign, measure, config.num_ctx),
            "fill-template",
            body.focus_file,
        ),
        lambda retrieval: fill_messages(pack, campaign, body, retrieval, config.num_ctx),
    )


@router.post(
    "/campaigns/{campaign_id}/fill-template",
    responses={
        404: {
            "model": FillTemplateErrorResponse,
            "description": "No such campaign, or the pack doesn't offer it",
        },
        503: {"model": ErrorResponse, "description": "Ollama failed before the reply began"},
    },
)
async def fill_template(
    reply: Annotated[OpenReply, Depends(open_fill)],
) -> AsyncIterator[ChatEvent]:
    """Stream the filled note. Nothing is saved, and the vault is never written."""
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
