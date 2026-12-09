"""GET /api/pack: what the web app needs from the active edition pack."""

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from loreiq_core.pack import LoreType, PrepInput, PrepLore

router = APIRouter(tags=["pack"])


class QuickButtonInfo(BaseModel):
    id: str
    label: str
    icon: str = Field(description="An emoji, or empty")


class PrepActionInfo(BaseModel):
    id: str
    label: str
    icon: str = Field(description="An emoji, or empty")
    lore: PrepLore = Field(description='"recaps" and "recap" need a session recap in the lore')
    input: PrepInput | None = Field(description="The text it asks for, if any")
    choices: list[str] = Field(description="Options for its choice, in order; empty for none")


class PackInfo(BaseModel):
    id: str = Field(description="The pack's id, as the pack setting names it")
    name: str
    version: str
    description: str
    lore_types: list[LoreType] = Field(description="The lore types in display order")
    quick_buttons: list[QuickButtonInfo] = Field(
        description="The quick buttons, in order (Live, and the empty chat)"
    )
    prep_actions: list[PrepActionInfo] = Field(description="The empty chat's Prep actions")


@router.get("/pack")
def get_pack(request: Request) -> PackInfo:
    """The active pack: its lore type labels, quick buttons and Prep actions, for the UI."""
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
        prep_actions=[
            PrepActionInfo(
                id=a.id, label=a.label, icon=a.icon, lore=a.lore, input=a.input, choices=a.choices
            )
            for a in pack.prep_actions
        ],
    )
