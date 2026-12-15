"""/api/campaigns/{id}/vault: a campaign's Obsidian vault and its import.

Setting the vault starts an import (vault_import.py), and the UI polls GET for
its progress. Saving the settings and starting or stopping the job happen under
one lock, so two overlapping requests can't leave the newest folder's import
replaced by a stale one. Only a request from this Mac itself may set, change or
clear the vault path (D70, kept by D72): it names a folder on this machine's
disk. Changing or clearing the vault deletes the entries the old one imported
(D66); the UI confirms that first, with the count from GET.
"""

import json
import os
import re
import sqlite3
import unicodedata
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, StringConstraints, field_validator

from loreiq_core.access import device_of
from loreiq_core.campaigns import SELECT as CAMPAIGN_SELECT
from loreiq_core.campaigns import Campaign
from loreiq_core.campaigns import fetch as fetch_campaign
from loreiq_core.db import get_db
from loreiq_core.errors import api_error
from loreiq_core.lore import remove_unused_tags
from loreiq_core.search_index import campaign_counts, get_indexer
from loreiq_core.vault import folder_state
from loreiq_core.vault_import import ImportJob, ImportJobs

router = APIRouter(prefix="/campaigns/{campaign_id}/vault", tags=["vault"])

Db = Annotated[sqlite3.Connection, Depends(get_db)]

MAX_PATH = 1000
MAX_EXCLUDES = 50
MAX_EXCLUDE = 200
# How many files and folders the "does it hold notes?" check looks at before
# giving up, so pasting a huge folder (a home folder) can't hang the request.
NOTE_SEARCH_LIMIT = 20_000

VaultPath = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_PATH)
]
Exclude = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_EXCLUDE)
]


# --- Models -----------------------------------------------------------------------------


class VaultSettings(BaseModel):
    path: VaultPath = Field(description="The vault's folder on this Mac, as an absolute path")
    excludes: list[Exclude] = Field(
        default=[],
        max_length=MAX_EXCLUDES,
        description='Extra paths or globs inside the vault to leave out, e.g. "Drafts/*"',
    )

    @field_validator("excludes")
    @classmethod
    def _unique(cls, value: list[str]) -> list[str]:
        """The excludes without repeats, in order."""
        return list(dict.fromkeys(value))


class LastImport(BaseModel):
    finished_at: str
    notes: int = Field(description="Vault entries the campaign holds after it")
    skipped: int = Field(description="Files and folders it left out")
    warnings: int = Field(description="Notes it read with a warning")


class NoteWarning(BaseModel):
    path: str
    message: str


class SkippedFile(BaseModel):
    path: str = Field(description='Inside the vault; a folder ends with "/"')
    reason: str


class ImportProgress(BaseModel):
    state: Literal["running", "done", "stopped", "failed"]
    phase: Literal["scanning", "reading", "finishing"]
    started_at: str
    finished_at: str | None
    total: int = Field(description="Notes found")
    read: int = Field(description="Notes read so far")
    added: int
    updated: int
    unchanged: int
    removed: int
    warnings: list[NoteWarning]
    skipped: list[SkippedFile]
    waiting: list[str] = Field(description="Notes still only in iCloud, not downloaded yet")
    downloading: int = Field(
        description="Notes only in iCloud when the import began, downloaded as they're read"
    )
    error: str | None


class SearchStatus(BaseModel):
    chunks: int = Field(description="Sections of the campaign's lore in the search index")
    embedded: int = Field(description="Sections the embedding model has read")
    state: Literal["ready", "embedding", "waiting"] = Field(
        description="waiting: embedding can't go on until `problem` is fixed"
    )
    problem: str | None


class VaultStatus(BaseModel):
    path: str | None = Field(description="The vault's folder, or null when none is set")
    excludes: list[str]
    entry_count: int = Field(description="Lore entries imported from the vault")
    last_import: LastImport | None = Field(description="The last import that finished")
    progress: ImportProgress | None = Field(
        description="The running or latest import since LoreIQ started, with its details"
    )
    can_change: bool = Field(description="Whether this device may set or clear the vault path")
    search: SearchStatus = Field(description="The campaign's lore in the search index")


VaultErrorCode = Literal[
    "campaign_not_found",
    "vault_local_only",
    "vault_path_not_absolute",
    "vault_folder_not_found",
    "vault_not_allowed",
    "vault_not_a_folder",
    "vault_has_no_notes",
    "vault_not_set",
]


class VaultErrorDetail(BaseModel):
    code: VaultErrorCode
    message: str


class VaultErrorResponse(BaseModel):
    detail: VaultErrorDetail


NOT_FOUND = {404: {"model": VaultErrorResponse, "description": "No such campaign"}}
LOCAL_ONLY = {
    403: {"model": VaultErrorResponse, "description": "Only this Mac may set the vault path"}
}
BAD_PATH = {400: {"model": VaultErrorResponse, "description": "The path isn't a vault folder"}}
NOT_SET = {409: {"model": VaultErrorResponse, "description": "The campaign has no vault"}}


# --- Helpers ----------------------------------------------------------------------------


def jobs_of(request: Request) -> ImportJobs:
    """The app's vault import jobs."""
    return request.app.state.vault_jobs


def is_local(request: Request) -> bool:
    """This Mac, by the socket's address (access.py): uvicorn only takes
    X-Forwarded-For from a proxy on this machine, so another device can't claim
    to be this one."""
    return device_of(request) == "mac"


def require_local(request: Request) -> None:
    """Refuse a request from a phone: only the Mac can set the vault folder."""
    if not is_local(request):
        raise api_error(
            403,
            "vault_local_only",
            "The vault folder can only be set on the Mac that runs LoreIQ.",
        )


# A backslash before a character, as a shell escapes one (`Mobile\ Documents`).
SHELL_ESCAPE = re.compile(r"\\(.)")


def unescaped(raw: str) -> str:
    r"""The path as pasted, unless only its shell-unescaped form exists: Finder's Copy
    as Pathname can give `Mobile\ Documents/iCloud\~md\~obsidian`. A path that
    really holds a backslash is kept, since it is tried first."""
    if "\\" not in raw or folder_state(Path(raw).expanduser()) != "missing":
        return raw
    plain = SHELL_ESCAPE.sub(r"\1", raw)
    return plain if folder_state(Path(plain).expanduser()) != "missing" else raw


def vault_folder(raw: str) -> str:
    """The folder a pasted path names, checked and resolved, or a 400 saying why not."""
    raw = unescaped(raw)
    path = Path(raw).expanduser()
    if not path.is_absolute():
        raise api_error(
            400,
            "vault_path_not_absolute",
            "Paste the vault folder's full path, starting with / (in Finder: right-click"
            " the folder, hold Option, Copy as Pathname).",
        )
    state = folder_state(path)
    if state == "folder" and not listable(path):
        state = "not_allowed"
    if state == "not_allowed":
        raise api_error(
            400,
            "vault_not_allowed",
            f"LoreIQ isn't allowed to read {raw}. On a Mac, open System Settings ›"
            " Privacy & Security › Files and Folders (or Full Disk Access), allow the app"
            " LoreIQ runs in, such as Terminal, then restart LoreIQ.",
        )
    if state == "missing":
        raise api_error(400, "vault_folder_not_found", f"There's no folder at {raw}.")
    if state == "file":
        raise api_error(400, "vault_not_a_folder", f"{raw} is a file, not a folder.")
    if not holds_notes(path):
        raise api_error(
            400, "vault_has_no_notes", f"{raw} has no Markdown notes (.md files) in it."
        )
    # Kept as spelled: on a disk that tells Unicode forms apart (Linux), the NFC
    # spelling of a decomposed folder name names a folder that doesn't exist.
    return str(path.resolve())


def same_folder_sql(db: sqlite3.Connection) -> None:
    """Let SQL compare folder paths in one Unicode form (macOS may hand back either)."""
    db.create_function(
        "nfc",
        1,
        lambda text: None if text is None else unicodedata.normalize("NFC", text),
        deterministic=True,
    )


def listable(folder: Path) -> bool:
    """Whether LoreIQ may list the folder (macOS privacy settings can forbid it)."""
    try:
        with os.scandir(folder):
            return True
    except PermissionError:
        return False


def holds_notes(root: Path) -> bool:
    """Whether the folder has a Markdown note anywhere, looking at up to NOTE_SEARCH_LIMIT names."""
    looked_at = 0
    for _folder, subfolders, filenames in os.walk(root):
        subfolders[:] = [name for name in subfolders if not name.startswith(".")]
        if any(name.lower().endswith(".md") and not name.startswith(".") for name in filenames):
            return True
        looked_at += len(subfolders) + len(filenames)
        if looked_at > NOTE_SEARCH_LIMIT:
            return False
    return False


def progress_of(job: ImportJob | None) -> ImportProgress | None:
    """An import job's progress for the API, or None when there's no job."""
    if job is None:
        return None
    return ImportProgress(
        state=job.state,
        phase=job.phase,
        started_at=job.started_at,
        finished_at=job.finished_at,
        total=job.total,
        read=job.read,
        added=job.added,
        updated=job.updated,
        unchanged=job.unchanged,
        removed=job.removed,
        warnings=[NoteWarning(path=w.path, message=w.message) for w in list(job.warnings)],
        skipped=[SkippedFile(path=path, reason=reason) for path, reason in list(job.skipped)],
        waiting=list(job.waiting),
        downloading=job.downloading,
        error=job.error,
    )


def status(request: Request, db: sqlite3.Connection, campaign_id: int) -> VaultStatus:
    """The campaign's vault: its folder, the last import, the running import's progress and the
    search index state. A missing campaign is a 404."""
    row = db.execute(
        "SELECT c.vault_path, c.vault_excludes, c.vault_imported_at, c.vault_note_count,"
        " c.vault_skipped_count, c.vault_warning_count,"
        " (SELECT count(*) FROM lore_entries e"
        "  WHERE e.campaign_id = c.id AND e.source = 'vault') AS entry_count"
        " FROM campaigns c WHERE c.id = ?",
        (campaign_id,),
    ).fetchone()
    if row is None:
        fetch_campaign(db, campaign_id)  # raises the 404
    job = jobs_of(request).get(campaign_id)
    if job is not None and job.vault_path != row["vault_path"]:
        job = None  # a job for a vault the campaign has since left
    last = None
    if row["vault_imported_at"] is not None:
        last = LastImport(
            finished_at=row["vault_imported_at"],
            notes=row["vault_note_count"],
            skipped=row["vault_skipped_count"],
            warnings=row["vault_warning_count"],
        )
    return VaultStatus(
        path=row["vault_path"],
        excludes=json.loads(row["vault_excludes"]),
        entry_count=row["entry_count"],
        last_import=last,
        progress=progress_of(
            job if job is not None and job.vault_path == row["vault_path"] else None
        ),
        can_change=is_local(request),
        search=search_status(request, db, campaign_id),
    )


def search_status(request: Request, db: sqlite3.Connection, campaign_id: int) -> SearchStatus:
    """The search index's state for the campaign: chunks, how many are embedded, and why it's
    waiting, if it is."""
    indexer = get_indexer(request)
    counts = campaign_counts(db, campaign_id, indexer.model_name)
    state = indexer.state(counts)
    return SearchStatus(
        chunks=counts.chunks,
        embedded=counts.embedded,
        state=state,
        problem=indexer.problem if state == "waiting" else None,
    )


# --- Routes -----------------------------------------------------------------------------
# Plain `def`: sqlite3 blocks, so FastAPI runs these in its thread pool.


@router.get("", responses=NOT_FOUND)
def get_vault(campaign_id: int, request: Request, db: Db) -> VaultStatus:
    """The campaign's vault, its last import, and the running import's progress."""
    return status(request, db, campaign_id)


@router.put("", responses=NOT_FOUND | LOCAL_ONLY | BAD_PATH)
def set_vault(campaign_id: int, body: VaultSettings, request: Request, db: Db) -> VaultStatus:
    """Set the vault folder (and extra excludes), then import it in the background.
    A different folder replaces the old vault's entries. With no folder before (an
    imported campaign, D158), vault entries already there are kept for the import
    to match by their path inside the vault."""
    require_local(request)
    folder = vault_folder(body.path)
    with jobs_of(request).settings_lock:
        same_folder_sql(db)
        deleted = db.execute(
            "DELETE FROM lore_entries WHERE campaign_id = ? AND source = 'vault'"
            " AND (SELECT vault_path FROM campaigns WHERE id = ?) IS NOT NULL"
            " AND nfc((SELECT vault_path FROM campaigns WHERE id = ?)) IS NOT nfc(?)",
            (campaign_id, campaign_id, campaign_id, folder),
        ).rowcount
        same = "nfc(vault_path) IS nfc(?)"
        cursor = db.execute(
            "UPDATE campaigns SET"
            f" vault_imported_at = CASE WHEN {same} THEN vault_imported_at END,"
            f" vault_note_count = CASE WHEN {same} THEN vault_note_count END,"
            f" vault_skipped_count = CASE WHEN {same} THEN vault_skipped_count END,"
            f" vault_warning_count = CASE WHEN {same} THEN vault_warning_count END,"
            " vault_path = ?, vault_excludes = ? WHERE id = ?",
            (folder, folder, folder, folder, folder, json.dumps(body.excludes), campaign_id),
        )
        if cursor.rowcount == 0:
            db.rollback()
            fetch_campaign(db, campaign_id)  # raises the 404
        if deleted:
            remove_unused_tags(db, campaign_id)
        db.commit()
        jobs_of(request).start(campaign_id, folder, body.excludes)
    request.app.state.vault_watcher.refresh()
    return status(request, db, campaign_id)


@router.delete("", responses=NOT_FOUND | LOCAL_ONLY)
def clear_vault(campaign_id: int, request: Request, db: Db) -> VaultStatus:
    """Disconnect the vault and delete the entries it imported."""
    require_local(request)
    with jobs_of(request).settings_lock:
        db.execute(
            "DELETE FROM lore_entries WHERE campaign_id = ? AND source = 'vault'", (campaign_id,)
        )
        cursor = db.execute(
            "UPDATE campaigns SET vault_path = NULL, vault_excludes = '[]',"
            " vault_imported_at = NULL, vault_note_count = NULL, vault_skipped_count = NULL,"
            " vault_warning_count = NULL WHERE id = ?",
            (campaign_id,),
        )
        if cursor.rowcount == 0:
            db.rollback()
            fetch_campaign(db, campaign_id)  # raises the 404
        remove_unused_tags(db, campaign_id)
        db.commit()
        jobs_of(request).forget(campaign_id)
    request.app.state.vault_watcher.refresh()
    get_indexer(request).poke()  # drops the entries' vectors
    return status(request, db, campaign_id)


@router.post("/import", status_code=202, responses=NOT_FOUND | NOT_SET)
def rescan_vault(campaign_id: int, request: Request, db: Db) -> VaultStatus:
    """Import the vault again (Re-scan). Unchanged notes are skipped. If an import
    is already running, this returns its progress instead of starting another."""
    with jobs_of(request).settings_lock:
        current = status(request, db, campaign_id)
        if current.path is None:
            raise api_error(409, "vault_not_set", "This campaign has no vault folder set.")
        jobs_of(request).start_unless_running(campaign_id, current.path, current.excludes)
    return status(request, db, campaign_id)


# --- Which campaign uses a vault (the Obsidian plugin) ---------------------------------

# Not under /campaigns/{campaign_id}: included before the campaigns router, so
# "for-vault" is never read as a campaign id.
lookup_router = APIRouter(prefix="/campaigns", tags=["vault"])


@lookup_router.get("/for-vault", responses=LOCAL_ONLY | BAD_PATH)
def campaigns_for_vault(
    request: Request,
    db: Db,
    path: Annotated[
        str,
        Query(
            min_length=1,
            max_length=4096,
            description="The vault folder's full path, as Obsidian has it open",
        ),
    ],
) -> list[Campaign]:
    """The campaigns whose vault is this folder, most recently opened first. The path is
    resolved as the vault setting resolves it and compared in one Unicode form, so a
    link to the folder or a decomposed accent still matches. Mac only: a phone never
    learns the Mac's folders."""
    require_local(request)
    folder = Path(path).expanduser()
    if not folder.is_absolute():
        raise api_error(400, "vault_path_not_absolute", "Send the vault folder's full path.")
    same_folder_sql(db)
    rows = db.execute(
        CAMPAIGN_SELECT + " WHERE nfc(c.vault_path) = nfc(?)"
        " ORDER BY c.last_opened_at IS NULL, c.last_opened_at DESC, c.id DESC",
        (str(folder.resolve()),),
    )
    return [Campaign(**row) for row in rows]
