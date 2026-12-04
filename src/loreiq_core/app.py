"""Builds the FastAPI app."""

from fastapi import FastAPI

from loreiq_core import __version__
from loreiq_core.api import build_api_router
from loreiq_core.settings import Settings


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build a fresh app. Tests pass their own Settings; uvicorn calls this with none."""
    settings = settings or Settings()
    app = FastAPI(title="LoreIQ", version=__version__)
    app.state.settings = settings
    app.include_router(build_api_router())
    return app
