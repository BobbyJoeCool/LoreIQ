"""Lore entries: the NPCs, places, factions and other notes a campaign holds.

Entries always live under their campaign (/api/campaigns/{id}/lore/...): an
entry id from another campaign is a 404, so no URL reaches across campaigns.
Aliases and tags are sent and received as plain lists of names; tags are shared
by a campaign's entries, created when first used and removed when unused.
Entries imported from the campaign's Obsidian vault (source "vault") are
read-only here: the vault is where they're edited. Their [[wikilinks]] are in
lore_links; text a vault shows for the same note at least twice ("the smith")
counts as a link alias of that note, worked out when read.

Saving an entry also rewrites its chunks in the search index (search_index.py),
in the same transaction, and wakes the background embedder once it's committed.
"""

import json
import re
import sqlite3
from collections.abc import Iterator
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

from loreiq_core.campaigns import NOT_FOUND as CAMPAIGN_NOT_FOUND
from loreiq_core.campaigns import fetch as fetch_campaign
from loreiq_core.db import get_db, utc_now
from loreiq_core.errors import api_error
from loreiq_core.pack import LoreType, LoreTypeName, active_pack
from loreiq_core.search_index import index_entry, keyword_search

router = APIRouter(tags=["lore"])

Db = Annotated[sqlite3.Connection, Depends(get_db)]

# Limits (decision D39).
MAX_NAME = 200
MAX_BODY = 50_000
MAX_LABEL = 100  # one alias or tag
MAX_ALIASES = 20
MAX_TAGS = 30
MAX_FIELDS = 50
MAX_FIELD_KEY = 50
MAX_FIELD_VALUE = 500
EXCERPT_LENGTH = 200


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_NAME)]
Body = Annotated[str, StringConstraints(max_length=MAX_BODY)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_LABEL)]
FieldKey = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_FIELD_KEY)
]
FieldValue = Annotated[str, StringConstraints(strip_whitespace=True, max_length=MAX_FIELD_VALUE)]


# --- Lore types, from the active pack -----------------------------------------------


def lore_types() -> list[LoreType]:
    """The active pack's lore types: labels and suggested fields, in display order."""
    return list(active_pack().lore_types)


# --- Models --------------------------------------------------------------------------


class LoreField(BaseModel):
    key: FieldKey
    value: FieldValue


class StoredField(BaseModel):
    """A field as stored. Imported notes aren't held to the editor's limits (D67)."""

    key: str
    value: str


def unique_labels(labels: list[str], limit: int, what: str) -> list[str]:
    """Drop repeats (ignoring case, keeping the first), then check the count."""
    seen: set[str] = set()
    kept = []
    for label in labels:
        if label.casefold() not in seen:
            seen.add(label.casefold())
            kept.append(label)
    if len(kept) > limit:
        raise ValueError(f"An entry can have at most {limit} {what}.")
    return kept


def check_fields(fields: list[LoreField]) -> list[LoreField]:
    """Refuse two fields with the same name, ignoring case."""
    seen: set[str] = set()
    for item in fields:
        if item.key.casefold() in seen:
            raise ValueError(f'Two fields are called "{item.key}". Field names must differ.')
        seen.add(item.key.casefold())
    return fields


class LoreEntryChanges(BaseModel):
    """What create and update share: the checks on aliases, tags and fields."""

    @field_validator("aliases", check_fields=False)
    @classmethod
    def _aliases(cls, value: list[str] | None) -> list[str] | None:
        """Trim the aliases and refuse duplicates or too many."""
        return None if value is None else unique_labels(value, MAX_ALIASES, "aliases")

    @field_validator("tags", check_fields=False)
    @classmethod
    def _tags(cls, value: list[str] | None) -> list[str] | None:
        """Trim the tags and refuse duplicates or too many."""
        return None if value is None else unique_labels(value, MAX_TAGS, "tags")

    @field_validator("fields", check_fields=False)
    @classmethod
    def _fields(cls, value: list[LoreField] | None) -> list[LoreField] | None:
        """Refuse two fields with the same name."""
        return None if value is None else check_fields(value)


class LoreEntryCreate(LoreEntryChanges):
    type: LoreTypeName
    name: Name
    body: Body = ""
    aliases: list[Label] = []
    tags: list[Label] = []
    fields: list[LoreField] = Field(default=[], max_length=MAX_FIELDS)
    dm_only: bool = False


class LoreEntryUpdate(LoreEntryChanges):
    """Any of the entry's parts. Lists given here replace the entry's lists."""

    type: LoreTypeName | None = None
    name: Name | None = None
    body: Body | None = None
    aliases: list[Label] | None = None
    tags: list[Label] | None = None
    fields: list[LoreField] | None = Field(default=None, max_length=MAX_FIELDS)
    dm_only: bool | None = None

    @model_validator(mode="after")
    def at_least_one(self) -> "LoreEntryUpdate":
        """Refuse an update that sends nothing, or sends null for a field."""
        if not self.model_fields_set:
            raise ValueError("Send at least one thing to change.")
        for name in self.model_fields_set:
            if getattr(self, name) is None:
                raise ValueError(f"{name} can't be null.")
        return self


class MatchedText(BaseModel):
    text: str
    hit: bool = Field(description="One of the words searched for")


class LoreEntrySummary(BaseModel):
    id: int
    campaign_id: int
    type: LoreTypeName
    name: str
    excerpt: str = Field(description="The body's first non-blank line, shortened")
    aliases: list[str]
    tags: list[str]
    dm_only: bool
    source: Literal["manual", "vault"]
    vault_file: str | None = Field(
        description="The note's path inside the vault; vault entries only"
    )
    file_modified_at: str | None = Field(description="When the note's file last changed")
    also_in_vault: bool = Field(
        description="A hand-written entry whose name a vault entry also has"
    )
    text_match: list[MatchedText] | None = Field(
        default=None,
        description="When a search found the entry by its text, not its names: the words"
        " around the match, the matched words marked",
    )
    created_at: str
    updated_at: str


class LinkTarget(BaseModel):
    target: str = Field(description="A note the body links to, as written in the link")
    entry_id: int | None = Field(description="The entry it resolves to, or null")


class Backlink(BaseModel):
    id: int
    name: str
    type: LoreTypeName


class LoreEntry(BaseModel):
    id: int
    campaign_id: int
    type: LoreTypeName
    name: str
    body: str
    aliases: list[str]
    tags: list[str]
    fields: list[StoredField]
    link_aliases: list[str] = Field(
        description="Text the vault shows for links to this note at least twice"
    )
    links: list[LinkTarget] = Field(
        description="Each target the body links to, once per spelling, as written"
    )
    backlinks: list[Backlink] = Field(description="The entries whose notes link here, by name")
    dm_only: bool
    source: Literal["manual", "vault"]
    vault_file: str | None = Field(
        description="The note's path inside the vault; vault entries only"
    )
    file_modified_at: str | None = Field(description="When the note's file last changed")
    also_in_vault: bool = Field(
        description="A hand-written entry whose name a vault entry also has"
    )
    created_at: str
    updated_at: str


class Tag(BaseModel):
    name: str
    count: int = Field(description="How many of the campaign's entries have this tag")


class LoreErrorDetail(BaseModel):
    code: Literal["campaign_not_found", "lore_entry_not_found", "lore_entry_read_only"]
    message: str


class LoreErrorResponse(BaseModel):
    detail: LoreErrorDetail


NOT_FOUND = {
    404: {"model": LoreErrorResponse, "description": "No such campaign, or no such entry in it"}
}
READ_ONLY = {409: {"model": LoreErrorResponse, "description": "A vault entry: edit it in Obsidian"}}


# --- Queries ---------------------------------------------------------------------------


def entry_not_found():
    """The 404 error for a lore entry that isn't in this campaign."""
    return api_error(404, "lore_entry_not_found", "That lore entry doesn't exist.")


def read_only():
    """The 409 error for changing a vault entry, which is edited in Obsidian."""
    return api_error(
        409,
        "lore_entry_read_only",
        "This entry comes from the campaign's Obsidian vault. Edit it in Obsidian.",
    )


def refuse_change(db: sqlite3.Connection, campaign_id: int, entry_id: int):
    """Why a write that matched no manual entry changed nothing: 404 or read-only."""
    fetch_entry(db, campaign_id, entry_id)  # raises the 404
    return read_only()


def without(row: sqlite3.Row, *columns: str) -> dict:
    """A row as a dict, leaving out the given columns."""
    return {key: value for key, value in dict(row).items() if key not in columns}


# The list shows the excerpt as plain text, so the Markdown is taken out of it.
LINE_PREFIX = re.compile(r"^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)*")
WIKILINK = re.compile(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]")
LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
# Emphasis marks hugging a word: **bold**, *italic*, __bold__, `code`. A lone
# "2 * 3" or a snake_case name is left alone.
EMPHASIS = re.compile(r"(?<![\w*_`])[*_`]+(?=\S)|(?<=\S)[*_`]+(?![\w*_`])")
RULE = re.compile(r"^\s*(?:[-*_]\s*){3,}$")


def plain_line(line: str) -> str:
    """A Markdown line as plain text: rules dropped, list and heading marks, links and emphasis
    removed."""
    if RULE.match(line):
        return ""
    line = LINE_PREFIX.sub("", line)
    line = WIKILINK.sub(r"\1", line)
    line = LINK.sub(r"\1", line)
    return EMPHASIS.sub("", line).strip()


CALLOUT_START = re.compile(r"^\s*>\s*\[![\w-]+")


def outside_callouts(body: str) -> Iterator[str]:
    """The body's lines, leaving out Obsidian callouts (`> [!infobox]` and the `>`
    lines under it), so a vault note's infobox doesn't become its excerpt."""
    in_callout = False
    for line in body.splitlines():
        if CALLOUT_START.match(line):
            in_callout = True
        elif not line.lstrip().startswith(">"):
            in_callout = False
        if not in_callout:
            yield line


def excerpt(body: str) -> str:
    """The list's one-line preview of an entry: its first non-empty line of plain text outside
    callouts, cut to EXCERPT_LENGTH."""
    line = next((plain for raw in outside_callouts(body) if (plain := plain_line(raw))), "")
    return line if len(line) <= EXCERPT_LENGTH else line[: EXCERPT_LENGTH - 1].rstrip() + "…"


def names_by_entry(db: sqlite3.Connection, sql: str, params: tuple) -> dict[int, list[str]]:
    """Run a query of (entry_id, name) rows and group the names by entry."""
    grouped: dict[int, list[str]] = {}
    for entry_id, name in db.execute(sql, params):
        grouped.setdefault(entry_id, []).append(name)
    return grouped


ALIASES = "SELECT a.entry_id, a.alias FROM lore_aliases a JOIN lore_entries e ON e.id = a.entry_id"
VAULT_NAMES = "SELECT DISTINCT name FROM lore_entries WHERE campaign_id = ? AND source = 'vault'"


def vault_names(db: sqlite3.Connection, campaign_id: int) -> set[str]:
    """The names of the campaign's vault entries, folded, for the "also in the vault"
    flag (compared in Python: SQLite's NOCASE only folds ASCII)."""
    return {name.casefold() for (name,) in db.execute(VAULT_NAMES, (campaign_id,))}


TAGS = """
    SELECT et.entry_id, t.name FROM lore_entry_tags et
    JOIN tags t ON t.id = et.tag_id
    JOIN lore_entries e ON e.id = et.entry_id
"""


# A link alias is shown text used for the same note at least this many times.
LINK_ALIAS_MIN_USES = 2


def link_aliases(db: sqlite3.Connection, campaign_id: int) -> dict[int, list[str]]:
    """Each entry's link aliases: shown text that links to it at least twice, not
    already its name or one of its aliases, in its most used spelling."""
    uses: dict[int, dict[str, list[str]]] = {}
    for to_entry, shown in db.execute(
        "SELECT l.to_entry, l.shown FROM lore_links l JOIN lore_entries e ON e.id = l.from_entry"
        " WHERE e.campaign_id = ? AND l.to_entry IS NOT NULL AND l.shown <> ''"
        " ORDER BY l.from_entry, l.position",
        (campaign_id,),
    ):
        uses.setdefault(to_entry, {}).setdefault(shown.casefold(), []).append(shown)
    names = names_by_entry(db, ALIASES + " WHERE e.campaign_id = ?", (campaign_id,))
    for entry_id, name in db.execute(
        "SELECT id, name FROM lore_entries WHERE campaign_id = ?", (campaign_id,)
    ):
        names.setdefault(entry_id, []).append(name)
    found: dict[int, list[str]] = {}
    for entry_id, spellings in uses.items():
        known = {name.casefold() for name in names.get(entry_id, [])}
        found[entry_id] = sorted(
            (
                max(set(written), key=written.count)  # the most used spelling
                for folded, written in spellings.items()
                if len(written) >= LINK_ALIAS_MIN_USES and folded not in known
            ),
            key=str.casefold,
        )
    return {entry_id: aliases for entry_id, aliases in found.items() if aliases}


def link_targets(db: sqlite3.Connection, entry_id: int) -> list[LinkTarget]:
    """The entry's outgoing links, each spelling once in body order, with the entry each one leads
    to (or None)."""
    seen: dict[str, LinkTarget] = {}
    for target, to_entry in db.execute(
        "SELECT target, to_entry FROM lore_links WHERE from_entry = ? AND target <> ''"
        " ORDER BY position",
        (entry_id,),
    ):
        # Each spelling once, as written: the UI matches the body's links exactly.
        seen.setdefault(target, LinkTarget(target=target, entry_id=to_entry))
    return list(seen.values())


def backlinks(db: sqlite3.Connection, entry_id: int) -> list[Backlink]:
    """The other entries that link to this one, sorted by name."""
    rows = db.execute(
        "SELECT DISTINCT e.id, e.name, e.type FROM lore_links l"
        " JOIN lore_entries e ON e.id = l.from_entry"
        " WHERE l.to_entry = ? AND l.from_entry <> ?",
        (entry_id, entry_id),
    ).fetchall()
    found = [Backlink(id=row["id"], name=row["name"], type=row["type"]) for row in rows]
    return sorted(found, key=lambda link: (link.name.casefold(), link.id))


def fetch_entry(db: sqlite3.Connection, campaign_id: int, entry_id: int) -> LoreEntry:
    """A lore entry with its aliases, tags, links and backlinks, or the 404 error."""
    row = db.execute(
        "SELECT * FROM lore_entries WHERE id = ? AND campaign_id = ?", (entry_id, campaign_id)
    ).fetchone()
    if row is None:
        raise entry_not_found()
    aliases = names_by_entry(db, ALIASES + " WHERE e.id = ? ORDER BY a.rowid", (entry_id,))
    tags = names_by_entry(db, TAGS + " WHERE e.id = ? ORDER BY t.name COLLATE NOCASE", (entry_id,))
    return LoreEntry(
        **without(row, "fields", "content_hash"),
        fields=json.loads(row["fields"]),
        aliases=aliases.get(entry_id, []),
        tags=tags.get(entry_id, []),
        also_in_vault=row["source"] == "manual"
        and row["name"].casefold() in vault_names(db, campaign_id),
        link_aliases=link_aliases(db, campaign_id).get(entry_id, []),
        links=link_targets(db, entry_id),
        backlinks=backlinks(db, entry_id),
    )


def set_aliases(db: sqlite3.Connection, entry_id: int, aliases: list[str]) -> None:
    """Replace an entry's aliases."""
    db.execute("DELETE FROM lore_aliases WHERE entry_id = ?", (entry_id,))
    db.executemany(
        "INSERT INTO lore_aliases (entry_id, alias) VALUES (?, ?)",
        [(entry_id, alias) for alias in aliases],
    )


def set_tags(db: sqlite3.Connection, campaign_id: int, entry_id: int, tags: list[str]) -> None:
    """Point the entry at these tags, creating any the campaign doesn't have yet.
    An existing tag keeps its spelling ("Tavern" stays "Tavern" if sent as "tavern")."""
    db.execute("DELETE FROM lore_entry_tags WHERE entry_id = ?", (entry_id,))
    for tag in tags:
        db.execute(
            "INSERT INTO tags (campaign_id, name) VALUES (?, ?) "
            "ON CONFLICT (campaign_id, name COLLATE NOCASE) DO NOTHING",
            (campaign_id, tag),
        )
        db.execute(
            "INSERT INTO lore_entry_tags (entry_id, tag_id) "
            "SELECT ?, id FROM tags WHERE campaign_id = ? AND name = ? COLLATE NOCASE",
            (entry_id, campaign_id, tag),
        )


def remove_unused_tags(db: sqlite3.Connection, campaign_id: int) -> None:
    """Delete the campaign's tags no entry uses any more."""
    db.execute(
        "DELETE FROM tags WHERE campaign_id = ? AND id NOT IN (SELECT tag_id FROM lore_entry_tags)",
        (campaign_id,),
    )


def is_missing_campaign(error: sqlite3.IntegrityError) -> bool:
    """Whether an IntegrityError means the campaign doesn't exist (its foreign key)."""
    return "FOREIGN KEY" in str(error)


# --- Routes ----------------------------------------------------------------------------
# Plain `def`: sqlite3 blocks, so FastAPI runs these in its thread pool.


@router.get("/campaigns/{campaign_id}/lore", responses=NOT_FOUND)
def list_lore(
    campaign_id: int,
    db: Db,
    type: Annotated[LoreTypeName | None, Query(description="Only this type")] = None,
    tag: Annotated[str | None, Query(description="Only entries with this tag")] = None,
    q: Annotated[
        str | None,
        Query(
            description="Text in the name, an alias or a link alias, any case; or every word"
            " of it in the entry's text (the last word may be the start of one)",
            max_length=200,
        ),
    ] = None,
) -> list[LoreEntrySummary]:
    """The campaign's entries, sorted by name. With `q`: the entries it names first, by
    name, then those whose text holds it, best match first."""
    fetch_campaign(db, campaign_id)
    sql = "SELECT * FROM lore_entries e WHERE e.campaign_id = ?"
    params: list = [campaign_id]
    if type is not None:
        sql += " AND e.type = ?"
        params.append(type)
    if tag is not None and tag.strip():
        sql += (
            " AND EXISTS (SELECT 1 FROM lore_entry_tags et JOIN tags t ON t.id = et.tag_id"
            " WHERE et.entry_id = e.id AND t.name = ? COLLATE NOCASE)"
        )
        params.append(tag.strip())
    rows = db.execute(sql, params).fetchall()

    in_campaign = " WHERE e.campaign_id = ?"
    aliases = names_by_entry(db, ALIASES + in_campaign + " ORDER BY a.rowid", (campaign_id,))
    tags = names_by_entry(
        db, TAGS + in_campaign + " ORDER BY t.name COLLATE NOCASE", (campaign_id,)
    )

    # Matched in Python, not SQL: SQLite's lower() only folds ASCII letters.
    needle = (q or "").strip().casefold()
    in_vault = vault_names(db, campaign_id)
    called = link_aliases(db, campaign_id) if needle else {}
    in_text = keyword_search(db, campaign_id, q) if needle else {}
    named, found_in_text = [], []
    for row in rows:
        names = [row["name"], *aliases.get(row["id"], []), *called.get(row["id"], [])]
        by_name = not needle or any(needle in name.casefold() for name in names)
        match = in_text.get(row["id"])
        if not by_name and match is None:
            continue
        entry = LoreEntrySummary(
            **without(row, "body", "fields", "content_hash"),
            excerpt=excerpt(row["body"]),
            aliases=aliases.get(row["id"], []),
            tags=tags.get(row["id"], []),
            also_in_vault=row["source"] == "manual" and row["name"].casefold() in in_vault,
            text_match=None
            if by_name
            else [MatchedText(text=part.text, hit=part.hit) for part in match.snippet],
        )
        if by_name:
            named.append(entry)
        else:
            found_in_text.append((match.order(), entry))
    named.sort(key=lambda entry: (entry.name.casefold(), entry.id))
    found_in_text.sort(key=lambda pair: (pair[0], pair[1].name.casefold(), pair[1].id))
    return named + [entry for _, entry in found_in_text]


@router.post("/campaigns/{campaign_id}/lore", status_code=201, responses=NOT_FOUND)
def create_lore(campaign_id: int, body: LoreEntryCreate, request: Request, db: Db) -> LoreEntry:
    """Create a hand-written lore entry, then queue it for the search index."""
    now = utc_now()
    try:
        cursor = db.execute(
            "INSERT INTO lore_entries"
            " (campaign_id, type, name, body, fields, dm_only, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                campaign_id,
                body.type,
                body.name,
                body.body,
                json.dumps([item.model_dump() for item in body.fields]),
                int(body.dm_only),
                now,
                now,
            ),
        )
    except sqlite3.IntegrityError as error:
        if is_missing_campaign(error):
            fetch_campaign(db, campaign_id)  # raises the 404
        raise  # pragma: no cover - the campaign is the only constraint left to break
    entry_id = cursor.lastrowid
    set_aliases(db, entry_id, body.aliases)
    set_tags(db, campaign_id, entry_id, body.tags)
    index_entry(db, entry_id)
    db.commit()
    request.app.state.indexer.poke()
    return fetch_entry(db, campaign_id, entry_id)


@router.get("/campaigns/{campaign_id}/lore/{entry_id}", responses=NOT_FOUND)
def get_lore(campaign_id: int, entry_id: int, db: Db) -> LoreEntry:
    """One lore entry, with its aliases, tags, links and backlinks."""
    return fetch_entry(db, campaign_id, entry_id)


@router.patch("/campaigns/{campaign_id}/lore/{entry_id}", responses=NOT_FOUND | READ_ONLY)
def update_lore(
    campaign_id: int, entry_id: int, body: LoreEntryUpdate, request: Request, db: Db
) -> LoreEntry:
    """Change a hand-written lore entry; a vault entry is a 409, a missing one a 404."""
    fields = None if body.fields is None else [item.model_dump() for item in body.fields]
    cursor = db.execute(
        "UPDATE lore_entries SET type = coalesce(?, type), name = coalesce(?, name),"
        " body = coalesce(?, body), fields = coalesce(?, fields),"
        " dm_only = coalesce(?, dm_only), updated_at = ?"
        " WHERE id = ? AND campaign_id = ? AND source = 'manual'",
        (
            body.type,
            body.name,
            body.body,
            None if fields is None else json.dumps(fields),
            None if body.dm_only is None else int(body.dm_only),
            utc_now(),
            entry_id,
            campaign_id,
        ),
    )
    if cursor.rowcount == 0:
        raise refuse_change(db, campaign_id, entry_id)
    if body.aliases is not None:
        set_aliases(db, entry_id, body.aliases)
    if body.tags is not None:
        set_tags(db, campaign_id, entry_id, body.tags)
        remove_unused_tags(db, campaign_id)
    index_entry(db, entry_id)
    db.commit()
    request.app.state.indexer.poke()
    return fetch_entry(db, campaign_id, entry_id)


@router.delete(
    "/campaigns/{campaign_id}/lore/{entry_id}",
    status_code=204,
    responses=NOT_FOUND | READ_ONLY,
)
def delete_lore(campaign_id: int, entry_id: int, request: Request, db: Db) -> Response:
    """Delete a hand-written lore entry and its unused tags; a vault entry is a 409, a missing one a
    404."""
    cursor = db.execute(
        "DELETE FROM lore_entries WHERE id = ? AND campaign_id = ? AND source = 'manual'",
        (entry_id, campaign_id),
    )
    if cursor.rowcount == 0:
        raise refuse_change(db, campaign_id, entry_id)
    remove_unused_tags(db, campaign_id)
    db.commit()
    request.app.state.indexer.poke()  # drops the entry's vectors
    return Response(status_code=204)


@router.get("/campaigns/{campaign_id}/tags", responses=CAMPAIGN_NOT_FOUND)
def list_tags(campaign_id: int, db: Db) -> list[Tag]:
    """The campaign's tags, with how many entries use each, by name."""
    fetch_campaign(db, campaign_id)
    rows = db.execute(
        "SELECT t.name, count(et.entry_id) AS count FROM tags t"
        " LEFT JOIN lore_entry_tags et ON et.tag_id = t.id"
        " WHERE t.campaign_id = ? GROUP BY t.id ORDER BY t.name COLLATE NOCASE",
        (campaign_id,),
    )
    return [Tag(name=row["name"], count=row["count"]) for row in rows]
