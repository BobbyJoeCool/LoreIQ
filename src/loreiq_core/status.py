"""Health of the API process itself."""

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from loreiq_core import __version__

router = APIRouter(tags=["status"])


class Health(BaseModel):
    status: Literal["ok"]
    version: str


@router.get("/health")
def health() -> Health:
    """The API process is up. Deliberately checks nothing else, Ollama included."""
    return Health(status="ok", version=__version__)
