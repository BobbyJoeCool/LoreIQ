"""GET /api/pack: what the web app needs from the active edition pack."""

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from loreiq_core.pack import LoreType

router = APIRouter(tags=["pack"])


class PackInfo(BaseModel):
    id: str = Field(description="The pack's id, as the pack setting names it")
    name: str
    version: str
    description: str
    lore_types: list[LoreType] = Field(description="The lore types in display order")


@router.get("/pack")
def get_pack(request: Request) -> PackInfo:
    pack = request.app.state.pack
    return PackInfo(
        id=pack.id,
        name=pack.name,
        version=pack.version,
        description=pack.description,
        lore_types=list(pack.lore_types),
    )
