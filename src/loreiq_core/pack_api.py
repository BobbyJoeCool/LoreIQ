"""GET /api/pack: what the web app needs from the active edition pack."""

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from loreiq_core.pack import LoreType

router = APIRouter(tags=["pack"])


class QuickButtonInfo(BaseModel):
    id: str
    label: str
    icon: str = Field(description="An emoji, or empty")


class PackInfo(BaseModel):
    id: str = Field(description="The pack's id, as the pack setting names it")
    name: str
    version: str
    description: str
    lore_types: list[LoreType] = Field(description="The lore types in display order")
    quick_buttons: list[QuickButtonInfo] = Field(description="Live mode's buttons, in order")


@router.get("/pack")
def get_pack(request: Request) -> PackInfo:
    pack = request.app.state.pack
    return PackInfo(
        id=pack.id,
        name=pack.name,
        version=pack.version,
        description=pack.description,
        lore_types=list(pack.lore_types),
        quick_buttons=[
            QuickButtonInfo(id=b.id, label=b.label, icon=b.icon) for b in pack.quick_buttons
        ],
    )
