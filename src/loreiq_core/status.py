"""Health of the API process, and a report on the model runtime."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from loreiq_core import __version__
from loreiq_core.model_settings import Provider, request_config
from loreiq_core.models import ChatModel, ModelError, ModelUnavailable, get_chat_model, is_installed

router = APIRouter(tags=["status"])


class Health(BaseModel):
    status: Literal["ok"]
    version: str


class OllamaStatus(BaseModel):
    reachable: bool
    url: str
    prep_model: str = Field(description="The chat's model")
    prep_model_installed: bool
    live_model: str = Field(description="The quick buttons' model")
    live_model_installed: bool
    embed_model: str
    embed_model_installed: bool


class Status(BaseModel):
    """What the apps check before a reply: the model runtime, and who answers in each mode."""

    ollama: OllamaStatus
    prep_provider: Provider = Field(
        default="ollama", description="Who answers in Prep; with hailiq, Ollama can be down"
    )
    live_provider: Provider = Field(default="ollama", description="Who answers in Live")


@router.get("/health")
def health() -> Health:
    """The API process is up. Deliberately checks nothing else, Ollama included."""
    return Health(status="ok", version=__version__)


@router.get("/status")
async def status(
    request: Request, chat_model: Annotated[ChatModel, Depends(get_chat_model)]
) -> Status:
    """Is Ollama reachable, and are each mode's model and the embedding model installed?

    Always 200: this endpoint reports state, and reporting worked even when the
    state is "Ollama is down". The UI decides what to show from the fields.
    """
    settings = request.app.state.settings
    prep, live = request_config("prep", request), request_config("live", request)
    reachable, prep_installed, live_installed, embed_installed = True, False, False, False
    try:
        models = await chat_model.list_models()
        prep_installed = is_installed(prep.model, models)
        live_installed = is_installed(live.model, models)
        embed_installed = is_installed(settings.embed_model, models)
    except ModelUnavailable:
        reachable = False
    except ModelError:
        # Ollama answered, but not usefully. It's up; the model can't be confirmed.
        pass
    return Status(
        ollama=OllamaStatus(
            reachable=reachable,
            url=settings.ollama_url,
            prep_model=prep.model,
            prep_model_installed=prep_installed,
            live_model=live.model,
            live_model_installed=live_installed,
            embed_model=settings.embed_model,
            embed_model_installed=embed_installed,
        ),
        prep_provider=prep.provider,
        live_provider=live.provider,
    )
