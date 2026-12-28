"""Builds the FastAPI app."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from loreiq_core import __version__
from loreiq_core.access import Access, AccessMiddleware
from loreiq_core.api import build_api_router
from loreiq_core.db import database_path, migrate
from loreiq_core.hailiq import HailIQClient
from loreiq_core.models import ChatModel
from loreiq_core.ollama import OllamaClient
from loreiq_core.ollama_control import OllamaControl, model_ping
from loreiq_core.pack import activate
from loreiq_core.replies import Replies
from loreiq_core.search_index import Indexer
from loreiq_core.settings import Settings
from loreiq_core.titles import TitleWriter
from loreiq_core.ui import add_ui_routes
from loreiq_core.vault_import import ImportJobs
from loreiq_core.vault_watch import VaultWatcher


def configure_logging(level: str) -> None:
    """Give LoreIQ's own loggers a handler. uvicorn configures only its own."""
    logger = logging.getLogger("loreiq_core")
    logger.setLevel(level.upper())
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s:     %(name)s %(message)s"))
        logger.addHandler(handler)


def create_app(
    settings: Settings | None = None,
    chat_model: ChatModel | None = None,
    watch_vaults: bool = True,
    hailiq: HailIQClient | None = None,
) -> FastAPI:
    """Build a fresh app. uvicorn calls this with no arguments; tests pass their
    own Settings, a ChatModel wired to the fake Ollama, a HailIQ client wired to the
    fake HailIQ, and watch_vaults=False unless they test the watcher (its imports would
    race their own)."""
    settings = settings or Settings()
    configure_logging(settings.log_level)
    # Checked in full here: a broken pack stops LoreIQ now, not mid-session.
    pack = activate(settings.pack)
    db_path = database_path(settings.data_dir)
    chat_model = chat_model or OllamaClient(settings.ollama_url)
    if hailiq is None and settings.hailiq_url and settings.hailiq_key:
        hailiq = HailIQClient(settings.hailiq_url, settings.hailiq_key.get_secret_value())
    replies = Replies(chat_model, hailiq)
    # Always Ollama's client: vectors from different models can't be compared.
    indexer = Indexer(db_path, chat_model, settings.embed_model)
    vault_jobs = ImportJobs(db_path, after_import=indexer.poke)
    vault_watcher = VaultWatcher(db_path, vault_jobs)
    title_writer = TitleWriter()
    ollama_control = OllamaControl(settings.ollama_url, model_ping(chat_model))

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        # At server startup, not in create_app: building the app without serving it
        # (generating the OpenAPI schema) must never create or migrate a database.
        # A database LoreIQ can't use stops startup here, with its message.
        """Server startup and shutdown: migrate the database and start the background workers, then
        stop them in order."""
        migrate(db_path)
        indexer.start()  # also embeds whatever an earlier run left
        if watch_vaults:
            vault_watcher.start()  # also imports every vault once, to catch up
        yield
        await title_writer.stop()
        await vault_watcher.stop()
        vault_jobs.shutdown()
        await indexer.stop()
        await ollama_control.shutdown()  # an Ollama LoreIQ started goes with it
        await replies.aclose()
        await chat_model.aclose()

    app = FastAPI(title="LoreIQ", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.db_path = db_path
    app.state.pack = pack
    app.state.chat_model = chat_model
    app.state.hailiq = hailiq
    app.state.replies = replies
    app.state.vault_jobs = vault_jobs
    app.state.indexer = indexer
    app.state.vault_watcher = vault_watcher
    app.state.title_writer = title_writer
    app.state.ollama_control = ollama_control
    app.state.access = access = Access(settings, db_path)
    # Before routing: the Host check and pairing cover the UI's pages too.
    app.add_middleware(AccessMiddleware, access=access)
    app.include_router(build_api_router())
    # Last, so the UI's catch-all route never shadows an API route.
    add_ui_routes(app, settings.ui_dir)
    return app
