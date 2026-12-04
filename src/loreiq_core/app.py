"""Builds the FastAPI app."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from loreiq_core import __version__
from loreiq_core.api import build_api_router
from loreiq_core.models import ChatModel
from loreiq_core.ollama import OllamaClient
from loreiq_core.settings import Settings


def create_app(settings: Settings | None = None, chat_model: ChatModel | None = None) -> FastAPI:
    """Build a fresh app. uvicorn calls this with no arguments; tests pass their
    own Settings, and a ChatModel wired to the fake Ollama."""
    settings = settings or Settings()
    chat_model = chat_model or OllamaClient(settings.ollama_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        await chat_model.aclose()

    app = FastAPI(title="LoreIQ", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.chat_model = chat_model
    app.include_router(build_api_router())
    return app
