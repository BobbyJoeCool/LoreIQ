"""Download a whole campaign as one JSON file, and import such a file as a new
campaign (step 6.6, D157–D159).

The file holds everything in the campaign (D157): its name, description and vault
excludes; every lore entry, vault entries included with their vault paths, aliases,
tags, fields and links between notes; saved chats with their messages; and Live
days with their cards. What LoreIQ can rebuild stays out: chunks, vectors and the
keyword index are rebuilt by the search indexer after an import. The vault folder
path stays out too (D158): an imported campaign has none until the DM sets one,
and the vault import then matches the vault entries by their path inside the vault.

Every id changes on import. Lore ids in saved sources (chats and Live cards) and
in links are rewritten to the new ones; a source naming an entry that isn't in the
file is dropped. The import runs in one transaction, so a bad file writes nothing.

Both routes are Mac only (D159): the file holds the whole campaign.
"""

import json
import re
import sqlite3
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import AfterValidator, BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from loreiq_core import __version__
from loreiq_core.access import MAC_ONLY, require_mac
from loreiq_core.campaigns import MAX_NAME, NOT_FOUND, Campaign, fetch
from loreiq_core.chat import SourcesEvent
from loreiq_core.conversations import ReplyState
from loreiq_core.db import connect, get_db, utc_now
from loreiq_core.errors import api_error
from loreiq_core.lore import StoredField
from loreiq_core.quick import CardState

FORMAT = "loreiq-campaign"
VERSION = 1  # bump when the format changes; older versions must keep importing
MAX_BYTES = 500 * 1024 * 1024  # import and download alike: every download can be imported
IMPORTED = " (imported)"

router = APIRouter(prefix="/campaigns", tags=["campaigns"])
Db = Annotated[sqlite3.Connection, Depends(get_db)]

TransferErrorCode = Literal["invalid_export", "export_too_large"]


class TransferErrorDetail(BaseModel):
    code: TransferErrorCode
    message: str


class TransferErrorResponse(BaseModel):
    detail: TransferErrorDetail


INVALID = {422: {"model": TransferErrorResponse, "description": "Not a file LoreIQ can import"}}
TOO_LARGE = {413: {"model": TransferErrorResponse, "description": "The file is too large"}}


# --- The file's shape ----------------------------------------------------------------
# Validated on import, so a hand-edited or damaged file fails with a message
# instead of half an import. The database's own checks catch the rest.


def stored_time(value: str) -> str:
    """A time with its timezone, rewritten as the database stores times (UTC,
    milliseconds, Z). Live days and titles do arithmetic on them."""
    moment = datetime.fromisoformat(value)
    if moment.tzinfo is None:
        raise ValueError("a time needs its timezone")
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


Time = Annotated[str, AfterValidator(stored_time)]


class ExportLink(BaseModel):
    position: int
    target: str
    heading: str = ""
    shown: str = ""
    embed: bool = False
    to: int | None = Field(default=None, description="The linked entry's id in this file")


class ExportEntry(BaseModel):
    id: int = Field(description="Its id in the exporting LoreIQ; only links and sources use it")
    type: str
    name: str
    body: str = ""
    fields: list[StoredField] = []  # the indexer and the lore pages read key and value
    dm_only: bool = False
    source: Literal["manual", "vault"] = "manual"
    vault_file: str | None = None
    content_hash: str | None = None
    file_modified_at: Time | None = None
    created_at: Time
    updated_at: Time
    aliases: list[str] = []
    tags: list[str] = []
    links: list[ExportLink] = []


class ExportMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str
    label: str | None = None
    state: ReplyState | None = None
    sources: SourcesEvent | None = None  # as the chat history reads it back
    created_at: Time


class ExportChat(BaseModel):
    title: str
    created_at: Time
    updated_at: Time
    client: Literal["web", "obsidian"] = "web"  # missing in files from before v1.1.0
    messages: list[ExportMessage] = []


class ExportCard(BaseModel):
    button: str
    input: str = ""
    reply: str
    state: CardState
    sources: SourcesEvent = SourcesEvent(entries=[])  # as the Live feed reads it back
    created_at: Time
    cleared_at: Time | None = None


class ExportDay(BaseModel):
    title: str | None = None
    started_at: Time
    updated_at: Time
    cards: list[ExportCard] = []


class ExportCampaign(BaseModel):
    name: str
    description: str = ""
    created_at: Time
    updated_at: Time
    vault_excludes: list[str] = []


class ExportFile(BaseModel):
    format: Literal["loreiq-campaign"]
    version: int
    exported_at: Time
    app_version: str
    campaign: ExportCampaign
    lore: list[ExportEntry] = []
    chats: list[ExportChat] = []
    live_days: list[ExportDay] = []


# --- Export --------------------------------------------------------------------------


def export_campaign(db: sqlite3.Connection, campaign_id: int) -> dict[str, Any]:
    """The campaign as the file holds it, read in one snapshot: a vault import or
    an edit committing meanwhile can't leave the file half old, half new."""
    db.execute("BEGIN DEFERRED")
    try:
        return read_campaign(db, campaign_id)
    finally:
        db.rollback()


def read_campaign(db: sqlite3.Connection, campaign_id: int) -> dict[str, Any]:
    """Everything an export holds about a campaign: its details, and each lore entry with its
    aliases, tags, fields and links. Raises the 404 for a missing campaign."""
    fetch(db, campaign_id)  # raises the 404
    row = db.execute(
        "SELECT name, description, created_at, updated_at, vault_excludes"
        " FROM campaigns WHERE id = ?",
        (campaign_id,),
    ).fetchone()
    aliases: dict[int, list[str]] = {}
    for entry_id, alias in db.execute(
        "SELECT a.entry_id, a.alias FROM lore_aliases a JOIN lore_entries e ON e.id = a.entry_id"
        " WHERE e.campaign_id = ? ORDER BY a.rowid",
        (campaign_id,),
    ):
        aliases.setdefault(entry_id, []).append(alias)
    tags: dict[int, list[str]] = {}
    for entry_id, name in db.execute(
        "SELECT et.entry_id, t.name FROM lore_entry_tags et JOIN tags t ON t.id = et.tag_id"
        " WHERE t.campaign_id = ? ORDER BY t.name COLLATE NOCASE",
        (campaign_id,),
    ):
        tags.setdefault(entry_id, []).append(name)
    links: dict[int, list[dict[str, Any]]] = {}
    for link in db.execute(
        "SELECT l.from_entry, l.position, l.target, l.heading, l.shown, l.embed, l.to_entry"
        " FROM lore_links l JOIN lore_entries e ON e.id = l.from_entry"
        " WHERE e.campaign_id = ? ORDER BY l.from_entry, l.position",
        (campaign_id,),
    ):
        links.setdefault(link["from_entry"], []).append(
            {
                "position": link["position"],
                "target": link["target"],
                "heading": link["heading"],
                "shown": link["shown"],
                "embed": bool(link["embed"]),
                "to": link["to_entry"],
            }
        )
    lore = [
        {
            "id": entry["id"],
            "type": entry["type"],
            "name": entry["name"],
            "body": entry["body"],
            "fields": json.loads(entry["fields"]),
            "dm_only": bool(entry["dm_only"]),
            "source": entry["source"],
            "vault_file": entry["vault_file"],
            "content_hash": entry["content_hash"],
            "file_modified_at": entry["file_modified_at"],
            "created_at": entry["created_at"],
            "updated_at": entry["updated_at"],
            "aliases": aliases.get(entry["id"], []),
            "tags": tags.get(entry["id"], []),
            "links": links.get(entry["id"], []),
        }
        for entry in db.execute(
            "SELECT * FROM lore_entries WHERE campaign_id = ? ORDER BY id", (campaign_id,)
        )
    ]
    chats = []
    for chat in db.execute(
        "SELECT id, title, created_at, updated_at, client FROM conversations"
        " WHERE campaign_id = ? ORDER BY id",
        (campaign_id,),
    ).fetchall():
        messages = [
            {
                "role": message["role"],
                "content": message["content"],
                "label": message["label"],
                "state": message["state"],
                "sources": json.loads(message["sources"]) if message["sources"] else None,
                "created_at": message["created_at"],
            }
            for message in db.execute(
                "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY id",
                (chat["id"],),
            )
        ]
        chats.append(
            {
                "title": chat["title"],
                "created_at": chat["created_at"],
                "updated_at": chat["updated_at"],
                "client": chat["client"],
                "messages": messages,
            }
        )
    days = []
    for day in db.execute(
        "SELECT id, title, started_at, updated_at FROM live_days WHERE campaign_id = ? ORDER BY id",
        (campaign_id,),
    ).fetchall():
        cards = [
            {
                "button": card["button"],
                "input": card["input"],
                "reply": card["reply"],
                "state": card["state"],
                "sources": json.loads(card["sources"]),
                "created_at": card["created_at"],
                "cleared_at": card["cleared_at"],
            }
            for card in db.execute(
                "SELECT * FROM live_cards WHERE day_id = ? ORDER BY id", (day["id"],)
            )
        ]
        days.append(
            {
                "title": day["title"],
                "started_at": day["started_at"],
                "updated_at": day["updated_at"],
                "cards": cards,
            }
        )
    return {
        "format": FORMAT,
        "version": VERSION,
        "exported_at": utc_now(),
        "app_version": __version__,
        "campaign": {
            "name": row["name"],
            "description": row["description"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "vault_excludes": json.loads(row["vault_excludes"]),
        },
        "lore": lore,
        "chats": chats,
        "live_days": days,
    }


def file_name(campaign_name: str, today: str) -> str:
    """loreiq-<campaign>-<YYYY-MM-DD>.json, the name reduced to safe characters."""
    slug = re.sub(r"[^a-z0-9]+", "-", campaign_name.lower()).strip("-")[:60].strip("-")
    return f"loreiq-{slug or 'campaign'}-{today}.json"


# --- Import --------------------------------------------------------------------------


def invalid(message: str):
    """The 422 error for a file that isn't a usable export, with the reason."""
    return api_error(422, "invalid_export", message)


def parse_export(raw: bytes) -> ExportFile:
    """The file, checked: LoreIQ's format, a version this LoreIQ reads, valid data."""
    try:
        data = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise invalid("That file isn't a LoreIQ campaign export (it isn't JSON).") from None
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise invalid("That file isn't a LoreIQ campaign export.")
    version = data.get("version")
    if not isinstance(version, int) or version < 1:
        raise invalid("That export has no format version LoreIQ knows.")
    if version > VERSION:
        raise invalid(
            f"That export was made by a newer LoreIQ (format {version})."
            " Update LoreIQ to import it."
        )
    try:
        return ExportFile.model_validate(data)
    except ValidationError as error:
        first = error.errors()[0]
        where = ".".join(str(part) for part in first["loc"])
        raise invalid(f"That export is damaged: {where}: {first['msg']}.") from None


def free_name(db: sqlite3.Connection, name: str) -> str:
    """The name, or with " (imported)", " (imported 2)"... when it's taken, kept
    within the name limit."""

    def taken(candidate: str) -> bool:
        """Whether a campaign already has this name, ignoring case."""
        return (
            db.execute(
                "SELECT 1 FROM campaigns WHERE name = ? COLLATE NOCASE", (candidate,)
            ).fetchone()
            is not None
        )

    name = name.strip()[:MAX_NAME] or "Imported campaign"
    if not taken(name):
        return name
    number = 1
    while True:
        suffix = IMPORTED if number == 1 else f" (imported {number})"
        candidate = name[: MAX_NAME - len(suffix)].rstrip() + suffix
        if not taken(candidate):
            return candidate
        number += 1


def remap_sources(sources: SourcesEvent, ids: dict[int, int]) -> str:
    """Saved sources, as stored, with each entry's id changed to its new one; an
    entry that wasn't in the file is dropped. Fields the file left out stay out
    (sources saved before v1.1.0 have no vault_file), so a re-export matches."""
    entries = [
        source.model_copy(update={"id": ids[source.id]})
        for source in sources.entries
        if source.id in ids
    ]
    return sources.model_copy(update={"entries": entries}).model_dump_json(
        exclude={"type"}, exclude_unset=True
    )


def import_campaign(db: sqlite3.Connection, export: ExportFile) -> int:
    """Write the export as a new campaign; the caller commits. Returns its id."""
    now = utc_now()
    source = export.campaign
    cursor = db.execute(
        "INSERT INTO campaigns (name, description, created_at, updated_at, vault_excludes)"
        " VALUES (?, ?, ?, ?, ?)",
        (
            free_name(db, source.name),
            source.description,
            source.created_at,
            now,
            json.dumps(source.vault_excludes),
        ),
    )
    campaign_id = cursor.lastrowid
    assert campaign_id is not None

    ids: dict[int, int] = {}
    for entry in export.lore:
        if entry.id in ids:
            raise invalid(f"That export is damaged: two lore entries have the id {entry.id}.")
        new = db.execute(
            "INSERT INTO lore_entries (campaign_id, type, name, body, fields, dm_only, source,"
            " vault_file, content_hash, file_modified_at, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                campaign_id,
                entry.type,
                entry.name,
                entry.body,
                json.dumps([field.model_dump() for field in entry.fields]),
                int(entry.dm_only),
                entry.source,
                entry.vault_file,
                entry.content_hash,
                entry.file_modified_at,
                entry.created_at,
                entry.updated_at,
            ),
        ).lastrowid
        assert new is not None
        ids[entry.id] = new
        for alias in entry.aliases:
            db.execute(
                "INSERT OR IGNORE INTO lore_aliases (entry_id, alias) VALUES (?, ?)", (new, alias)
            )
        for tag in entry.tags:
            db.execute(
                "INSERT OR IGNORE INTO tags (campaign_id, name) VALUES (?, ?)", (campaign_id, tag)
            )
            db.execute(
                "INSERT OR IGNORE INTO lore_entry_tags (entry_id, tag_id)"
                " SELECT ?, id FROM tags WHERE campaign_id = ? AND name = ? COLLATE NOCASE",
                (new, campaign_id, tag),
            )
    for entry in export.lore:
        for link in entry.links:
            db.execute(
                "INSERT OR IGNORE INTO lore_links"
                " (from_entry, position, target, heading, shown, embed, to_entry)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    ids[entry.id],
                    link.position,
                    link.target,
                    link.heading,
                    link.shown,
                    int(link.embed),
                    ids.get(link.to) if link.to is not None else None,
                ),
            )

    for chat in export.chats:
        chat_id = db.execute(
            "INSERT INTO conversations (campaign_id, title, created_at, updated_at, client)"
            " VALUES (?, ?, ?, ?, ?)",
            (campaign_id, chat.title, chat.created_at, chat.updated_at, chat.client),
        ).lastrowid
        for message in chat.messages:
            sources = remap_sources(message.sources, ids) if message.sources is not None else None
            db.execute(
                "INSERT INTO conversation_messages"
                " (conversation_id, role, content, label, state, sources, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    chat_id,
                    message.role,
                    message.content,
                    message.label,
                    message.state,
                    sources,
                    message.created_at,
                ),
            )

    for day in export.live_days:
        day_id = db.execute(
            "INSERT INTO live_days (campaign_id, title, started_at, updated_at)"
            " VALUES (?, ?, ?, ?)",
            (campaign_id, day.title, day.started_at, day.updated_at),
        ).lastrowid
        for card in day.cards:
            db.execute(
                "INSERT INTO live_cards (campaign_id, day_id, button, input, reply, state,"
                " sources, created_at, cleared_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    campaign_id,
                    day_id,
                    card.button,
                    card.input,
                    card.reply,
                    card.state,
                    remap_sources(card.sources, ids),
                    card.created_at,
                    card.cleared_at,
                ),
            )
    return campaign_id


# --- Routes --------------------------------------------------------------------------


@router.get(
    "/{campaign_id}/export",
    responses={
        200: {"content": {"application/json": {}}, "description": "The campaign, as a file"},
        **NOT_FOUND,
        **TOO_LARGE,
        **MAC_ONLY,
    },
    dependencies=[Depends(require_mac)],
)
def download_campaign(campaign_id: int, db: Db) -> Response:
    """The whole campaign as one JSON file, offered as a download (D157). Mac only."""
    export = export_campaign(db, campaign_id)
    today = datetime.now(UTC).date().isoformat()
    name = file_name(export["campaign"]["name"], today)
    content = json.dumps(export, ensure_ascii=False, indent=1).encode()
    if len(content) > MAX_BYTES:
        # Refused rather than offered as a backup that Import would turn away.
        raise api_error(
            413,
            "export_too_large",
            f"This campaign is over {MAX_BYTES // (1024 * 1024)} MB as a file,"
            " more than Import can read back.",
        )
    return Response(
        content=content,
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


async def read_limited(request: Request) -> bytes:
    """The request body, refused with a 413 once it passes MAX_BYTES (by its declared length, or
    while it streams in)."""
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BYTES:
        raise too_large()
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BYTES:
            raise too_large()
        chunks.append(chunk)
    return b"".join(chunks)


def too_large():
    """The 413 error for an export over MAX_BYTES."""
    return api_error(413, "export_too_large", f"That file is over {MAX_BYTES // (1024 * 1024)} MB.")


@router.post(
    "/import",
    status_code=201,
    responses={**INVALID, **TOO_LARGE, **MAC_ONLY},
    dependencies=[Depends(require_mac)],
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": {"type": "object"}}},
            "description": "The exported file's contents, as sent",
        }
    },
)
async def upload_campaign(request: Request) -> Campaign:
    """Import an exported file as a new campaign, in one transaction (D159). A name
    clash gets " (imported)" added. Mac only."""
    export = parse_export(await read_limited(request))

    def write() -> int:
        """Import the export in one transaction and return the new campaign's id; a damaged export
        rolls back as a 422."""
        db = connect(request.app.state.db_path)
        try:
            try:
                campaign_id = import_campaign(db, export)
            except sqlite3.IntegrityError as error:
                db.rollback()
                raise invalid(f"That export is damaged: {error}.") from None
            except BaseException:
                db.rollback()
                raise
            db.commit()
            return campaign_id
        finally:
            db.close()

    campaign_id = await run_in_threadpool(write)
    request.app.state.indexer.poke()  # chunks and vectors for the imported lore

    def read() -> Campaign:
        """The imported campaign, read on its own connection."""
        db = connect(request.app.state.db_path)
        try:
            return fetch(db, campaign_id)
        finally:
            db.close()

    return await run_in_threadpool(read)
