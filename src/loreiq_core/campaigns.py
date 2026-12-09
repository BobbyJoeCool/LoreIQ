"""/api/campaigns: create, list, rename, open and delete campaigns."""

import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field, StringConstraints, model_validator

from loreiq_core.access import MAC_ONLY, require_mac
from loreiq_core.db import get_db, utc_now
from loreiq_core.errors import api_error

MAX_NAME = 60  # names saved before #97 may be up to 100; they keep them
MAX_DESCRIPTION = 2000

router = APIRouter(prefix="/campaigns", tags=["campaigns"])

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_NAME)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=MAX_DESCRIPTION)]
Db = Annotated[sqlite3.Connection, Depends(get_db)]


# --- Models -----------------------------------------------------------------------------


class CampaignCreate(BaseModel):
    name: Name
    description: Description = ""


class CampaignUpdate(BaseModel):
    """Only the fields sent are changed."""

    name: Name | None = None
    description: Description | None = None

    @model_validator(mode="after")
    def something_to_change(self) -> "CampaignUpdate":
        """Refuse an update that changes nothing."""
        if self.name is None and self.description is None:
            raise ValueError("Send a name, a description, or both")
        return self


class Campaign(BaseModel):
    id: int
    name: str
    description: str
    created_at: str
    updated_at: str
    last_opened_at: str | None
    lore_count: int = Field(description="How many lore entries the campaign holds")


CampaignErrorCode = Literal["campaign_not_found", "campaign_name_taken"]


class CampaignErrorDetail(BaseModel):
    code: CampaignErrorCode
    message: str


class CampaignErrorResponse(BaseModel):
    detail: CampaignErrorDetail


NOT_FOUND = {404: {"model": CampaignErrorResponse, "description": "No such campaign"}}
NAME_TAKEN = {409: {"model": CampaignErrorResponse, "description": "The name is in use"}}


# --- Queries ----------------------------------------------------------------------------

SELECT = """
    SELECT c.id, c.name, c.description, c.created_at, c.updated_at, c.last_opened_at,
           (SELECT count(*) FROM lore_entries e WHERE e.campaign_id = c.id) AS lore_count
    FROM campaigns c
"""


def fetch(db: sqlite3.Connection, campaign_id: int) -> Campaign:
    """The campaign with its lore count, or the 404 error."""
    row = db.execute(SELECT + " WHERE c.id = ?", (campaign_id,)).fetchone()
    if row is None:
        raise api_error(404, "campaign_not_found", "That campaign doesn't exist.")
    return Campaign(**row)


def name_taken(name: str):
    """The 409 error for a name another campaign already has."""
    return api_error(409, "campaign_name_taken", f'A campaign called "{name}" already exists.')


def is_name_clash(error: sqlite3.IntegrityError) -> bool:
    """Whether an IntegrityError is the unique campaign name."""
    return "UNIQUE" in str(error) and "campaigns.name" in str(error)


# --- Routes -----------------------------------------------------------------------------
# Plain `def`: sqlite3 blocks, so FastAPI runs these in its thread pool.


@router.get("")
def list_campaigns(db: Db) -> list[Campaign]:
    """All campaigns, most recently opened first, then newest first."""
    rows = db.execute(
        SELECT + " ORDER BY c.last_opened_at IS NULL, c.last_opened_at DESC, c.id DESC"
    )
    return [Campaign(**row) for row in rows]


@router.post("", status_code=201, responses=NAME_TAKEN)
def create_campaign(body: CampaignCreate, db: Db) -> Campaign:
    """Create a campaign; a name already in use (ignoring case) is a 409."""
    now = utc_now()
    try:
        cursor = db.execute(
            "INSERT INTO campaigns (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (body.name, body.description, now, now),
        )
    except sqlite3.IntegrityError as error:
        if is_name_clash(error):
            raise name_taken(body.name) from error
        raise  # pragma: no cover - the name is the only constraint a campaign can break
    db.commit()
    return fetch(db, cursor.lastrowid)


@router.get("/{campaign_id}", responses=NOT_FOUND)
def get_campaign(campaign_id: int, db: Db) -> Campaign:
    """One campaign, with its lore count."""
    return fetch(db, campaign_id)


@router.patch("/{campaign_id}", responses=NOT_FOUND | NAME_TAKEN)
def update_campaign(campaign_id: int, body: CampaignUpdate, db: Db) -> Campaign:
    # One UPDATE: the name clash comes back as an IntegrityError, so there's no
    # read to race with another request.
    """Rename a campaign or change its description; a name already in use is a 409."""
    try:
        cursor = db.execute(
            "UPDATE campaigns SET name = coalesce(?, name),"
            " description = coalesce(?, description), updated_at = ? WHERE id = ?",
            (body.name, body.description, utc_now(), campaign_id),
        )
    except sqlite3.IntegrityError as error:
        if is_name_clash(error):
            raise name_taken(body.name) from error
        raise  # pragma: no cover - the name is the only constraint a campaign can break
    if cursor.rowcount == 0:
        fetch(db, campaign_id)  # raises the 404
    db.commit()
    return fetch(db, campaign_id)


@router.post("/{campaign_id}/open", status_code=204, responses=NOT_FOUND)
def open_campaign(campaign_id: int, db: Db) -> Response:
    """Mark the campaign as opened now, so LoreIQ starts in it next time (on any device)."""
    cursor = db.execute(
        "UPDATE campaigns SET last_opened_at = ? WHERE id = ?", (utc_now(), campaign_id)
    )
    if cursor.rowcount == 0:
        fetch(db, campaign_id)  # raises the 404
    db.commit()
    return Response(status_code=204)


@router.delete("/{campaign_id}", status_code=204, responses={**NOT_FOUND, **MAC_ONLY})
def delete_campaign(campaign_id: int, request: Request, db: Db) -> Response:
    """Delete the campaign and everything in it (its lore, aliases and tags).
    Only the Mac running LoreIQ may (D72): a paired phone can't."""
    require_mac(request)
    cursor = db.execute("DELETE FROM campaigns WHERE id = ?", (campaign_id,))
    if cursor.rowcount == 0:
        fetch(db, campaign_id)  # raises the 404
    db.commit()
    request.app.state.indexer.poke()  # drops its lore's vectors
    request.app.state.vault_watcher.refresh()  # stops watching its vault
    return Response(status_code=204)
