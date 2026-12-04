"""Health of the API process, and a report on the model runtime."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from loreiq_core import __version__
from loreiq_core.models import ChatModel, ModelError, ModelUnavailable, get_chat_model, is_installed

router = APIRouter(tags=["status"])


class Health(BaseModel):
    status: Literal["ok"]
    version: str


class OllamaStatus(BaseModel):
    reachable: bool
    url: str
    chat_model: str
    model_installed: bool
    embed_model: str
    embed_model_installed: bool


class Status(BaseModel):
    ollama: OllamaStatus


@router.get("/health")
def health() -> Health:
    """The API process is up. Deliberately checks nothing else, Ollama included."""
    return Health(status="ok", version=__version__)


@router.get("/status")
async def status(
    request: Request, chat_model: Annotated[ChatModel, Depends(get_chat_model)]
) -> Status:
    """Is Ollama reachable, and is the chat model installed?

    Always 200: this endpoint reports state, and reporting worked even when the
    state is "Ollama is down". The UI decides what to show from the fields.
    """
    settings = request.app.state.settings
    reachable, installed, embed_installed = True, False, False
    try:
        models = await chat_model.list_models()
        installed = is_installed(settings.chat_model, models)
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
            chat_model=settings.chat_model,
            model_installed=installed,
            embed_model=settings.embed_model,
            embed_model_installed=embed_installed,
        )
    )
