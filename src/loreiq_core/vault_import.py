"""Importing a campaign's Obsidian vault into its lore, in the background.

One job per campaign, on its own thread. The job scans the vault, reads each
note, classifies it and upserts it as a lore entry (source "vault", keyed by its
path inside the vault), then removes the entries whose files are gone. A note
whose hash hasn't changed since the last import is skipped.

Each note is written in its own short transaction, so the job never holds the
write lock for long and the app stays usable while it runs. Every transaction
starts with BEGIN IMMEDIATE (the write lock first, so it waits for other writers
instead of failing on a stale snapshot) and then checks that the campaign still
points at this vault: if it was changed, cleared or deleted, or a newer job
replaced this one, the job stops without writing.

The job's progress and its file-by-file warnings live here, in memory; the
summary of a finished import is saved on the campaign.
"""

import json
import logging
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Literal

from loreiq_core.classify import classify
from loreiq_core.db import connect, utc_now
from loreiq_core.links import NoteIndex, is_note_target
from loreiq_core.lore import remove_unused_tags, set_aliases, set_tags
from loreiq_core.pack import active_pack
from loreiq_core.search_index import index_entry
from loreiq_core.vault import Link, VaultNote, default_rules, folder_state, read_note, scan

logger = logging.getLogger(__name__)

JobState = Literal["running", "done", "stopped", "failed"]
JobPhase = Literal["scanning", "reading", "finishing"]
STOP_WAIT_SECONDS = 5.0


class Stopped(Exception):
    """The campaign no longer wants this import."""


class VaultMissing(Exception):
    """The vault folder isn't there (moved, renamed, or its drive is gone)."""


class VaultNotAllowed(Exception):
    """The vault folder is hidden from LoreIQ (macOS privacy settings, permissions)."""


@dataclass(frozen=True)
class NoteWarning:
    path: str
    message: str


@dataclass
class ImportJob:
    campaign_id: int
    vault_path: str
    excludes: tuple[str, ...]
    started_at: str = field(default_factory=utc_now)
    state: JobState = "running"
    phase: JobPhase = "scanning"
    total: int = 0  # notes found
    read: int = 0  # notes read so far
    added: int = 0
    updated: int = 0
    unchanged: int = 0
    removed: int = 0
    warnings: list[NoteWarning] = field(default_factory=list)
    skipped: list[tuple[str, str]] = field(default_factory=list)  # (path, reason)
    waiting: list[str] = field(default_factory=list)
    downloading: int = 0  # notes only in iCloud when the scan found them
    error: str | None = None
    finished_at: str | None = None
    stop_requested: threading.Event = field(default_factory=threading.Event, repr=False)
    finished: threading.Event = field(default_factory=threading.Event, repr=False)


class ImportJobs:
    """The app's import jobs: at most one running per campaign."""

    def __init__(self, db_path: Path, after_import: Callable[[], None] = lambda: None) -> None:
        """No jobs yet; after_import runs when an import finishes (it wakes the search indexer)."""
        self.db_path = db_path
        self.after_import = after_import  # wakes the search indexer
        self.lock = threading.Lock()
        # Held by the vault routes from saving a campaign's vault settings until its
        # job is started or stopped, so the job always matches the newest settings.
        self.settings_lock = threading.Lock()
        self.jobs: dict[int, ImportJob] = {}
        self.threads: dict[int, threading.Thread] = {}

    def get(self, campaign_id: int) -> ImportJob | None:
        """The campaign's latest import job, or None."""
        with self.lock:
            return self.jobs.get(campaign_id)

    def is_current(self, job: ImportJob) -> bool:
        """Whether the job is still the campaign's latest (a newer one replaces it)."""
        with self.lock:
            return self.jobs.get(job.campaign_id) is job

    def start(self, campaign_id: int, vault_path: str, excludes: list[str]) -> ImportJob:
        """Start an import, replacing (and stopping) any job the campaign has."""
        job = ImportJob(campaign_id, vault_path, tuple(excludes))
        with self.lock:
            old = self.jobs.get(campaign_id)
            if old is not None:
                old.stop_requested.set()
            self.jobs[campaign_id] = job
            thread = threading.Thread(
                target=run, args=(self, job), name=f"vault-import-{campaign_id}", daemon=True
            )
            self.threads[campaign_id] = thread
        thread.start()
        return job

    def start_unless_running(self, campaign_id: int, vault_path: str, excludes: list[str]):
        """Start an import, or return the one already running for the campaign."""
        with self.lock:
            job = self.jobs.get(campaign_id)
        if job is not None and job.state == "running":
            return job
        return self.start(campaign_id, vault_path, excludes)

    def forget(self, campaign_id: int) -> None:
        """Stop the campaign's job and drop its details (the vault was cleared)."""
        with self.lock:
            job = self.jobs.pop(campaign_id, None)
        if job is not None:
            job.stop_requested.set()

    def wait(self, campaign_id: int, timeout: float = STOP_WAIT_SECONDS) -> ImportJob | None:
        """Wait (up to timeout) for the campaign's job to finish, and return it."""
        job = self.get(campaign_id)
        if job is not None:
            job.finished.wait(timeout)
        return job

    def shutdown(self) -> None:
        """Ask every running import to stop, and wait for their threads."""
        with self.lock:
            jobs = list(self.jobs.values())
            threads = list(self.threads.values())
        for job in jobs:
            job.stop_requested.set()
        for thread in threads:
            thread.join(STOP_WAIT_SECONDS)


# --- The job --------------------------------------------------------------------------


def run(jobs: ImportJobs, job: ImportJob) -> None:
    """Run an import job in its thread, recording how it ended (done, stopped or failed) and logging
    the counts."""
    connection = None
    try:
        connection = connect(jobs.db_path)
        connection.autocommit = True  # transactions are opened explicitly below
        import_vault(jobs, job, connection)
        job.state = "done"
        logger.info(
            "vault import for campaign %d: %d notes, %d added, %d updated, %d unchanged, "
            "%d removed, %d warnings",
            job.campaign_id,
            job.total,
            job.added,
            job.updated,
            job.unchanged,
            job.removed,
            len(job.warnings),
        )
    except Stopped:
        job.state = "stopped"
    except Exception as error:
        job.state = "failed"
        job.error = describe(error)
        logger.exception("vault import for campaign %d failed", job.campaign_id)
    finally:
        if connection is not None:
            connection.close()
        job.finished_at = utc_now()
        jobs.after_import()  # first, so whoever waits on `finished` sees the indexer busy
        job.finished.set()


def describe(error: Exception) -> str:
    """What a failed import tells the DM, with how to fix it where there's a fix."""
    if isinstance(error, VaultMissing):
        return (
            "The vault folder isn't there any more. If it moved, set its new path;"
            " the entries from the last import are kept until then."
        )
    if isinstance(error, VaultNotAllowed):
        return (
            "LoreIQ isn't allowed to read the vault folder. On a Mac, open System Settings ›"
            " Privacy & Security › Files and Folders (or Full Disk Access), allow the app"
            " LoreIQ runs in, such as Terminal, then restart LoreIQ. The entries from the"
            " last import are kept until then."
        )
    if isinstance(error, OSError) and error.strerror:
        return f"The vault couldn't be read: {error.strerror}."
    return "The import stopped because of an unexpected error. The server log has details."


def import_vault(jobs: ImportJobs, job: ImportJob, connection: sqlite3.Connection) -> None:
    """Import the vault: scan it, read and save new and changed notes, remove notes that are gone,
    then resolve links. A missing or unreadable folder raises instead, keeping the entries."""
    root = Path(job.vault_path)
    state = folder_state(root)
    if state == "not_allowed":
        raise VaultNotAllowed
    if state != "folder":
        # A missing folder scans as empty, which would remove every entry. An
        # unplugged drive or a signed-out iCloud shouldn't wipe the campaign's lore.
        raise VaultMissing
    rules = replace(default_rules(), extra_excludes=job.excludes)
    rules_key = active_pack().vault_fingerprint
    found = scan(root, rules)
    job.total = len(found.notes)
    job.skipped = [(item.path, item.reason) for item in found.skipped]
    job.waiting = list(found.waiting)
    job.downloading = len(found.downloading)
    cloud_only = set(found.downloading)
    job.phase = "reading"

    known = dict(
        connection.execute(
            "SELECT vault_file, content_hash FROM lore_entries"
            " WHERE campaign_id = ? AND source = 'vault'",
            (job.campaign_id,),
        ).fetchall()
    )
    keep = set(found.notes) | set(found.waiting)  # a note waiting on iCloud isn't gone
    # Entries whose files are gone, by content: a note that turns up under a new
    # path with the same bytes was renamed or moved, and keeps its entry (and id).
    gone_by_hash: dict[str, list[str]] = {}
    for vault_file, stored in known.items():
        if vault_file not in keep and not inside(vault_file, found.unreadable):
            gone_by_hash.setdefault(file_hash(stored), []).append(vault_file)
    noted: set[str] = set()
    for folder in found.unreadable:
        shown = f"{folder}/" if folder else "The vault folder"
        job.warnings.append(NoteWarning(shown, "couldn't be listed; its entries were kept"))
        noted.add(shown)

    for path in found.notes:
        if job.stop_requested.is_set():
            raise Stopped
        try:
            note = read_note(root, path, rules)
        except OSError as error:
            reason = (
                "is only in iCloud and couldn't be downloaded; its entry was kept"
                if path in cloud_only
                else f"couldn't be read: {error.strerror or error}"
            )
            job.warnings.append(NoteWarning(path, reason))
            noted.add(path)
            job.read += 1
            continue  # its entry, if any, stays as it was
        for message in note.warnings:
            job.warnings.append(NoteWarning(path, message))
            noted.add(path)
        moved_from = None
        if path not in known and gone_by_hash.get(note.content_hash):
            moved_from = gone_by_hash[note.content_hash].pop(0)
        if known.get(path) == stamp(note.content_hash, rules_key):
            job.unchanged += 1
        else:
            with write(jobs, job, connection):
                if moved_from is not None:
                    connection.execute(
                        "UPDATE lore_entries SET vault_file = ?"
                        " WHERE campaign_id = ? AND source = 'vault' AND vault_file = ?",
                        (path, job.campaign_id, moved_from),
                    )
                upsert(connection, job.campaign_id, note, rules_key)
            if path in known or moved_from is not None:
                job.updated += 1
            else:
                job.added += 1
        job.read += 1

    job.phase = "finishing"
    with write(jobs, job, connection):
        gone = [
            (entry_id,)
            for entry_id, vault_file in connection.execute(
                "SELECT id, vault_file FROM lore_entries"
                " WHERE campaign_id = ? AND source = 'vault'",
                (job.campaign_id,),
            )
            if vault_file not in keep and not inside(vault_file, found.unreadable)
        ]
        connection.executemany("DELETE FROM lore_entries WHERE id = ?", gone)
        job.removed = len(gone)
        resolve_links(connection, job.campaign_id)
        remove_unused_tags(connection, job.campaign_id)
        connection.execute(
            "UPDATE campaigns SET vault_imported_at = ?,"
            " vault_note_count = (SELECT count(*) FROM lore_entries"
            "   WHERE campaign_id = campaigns.id AND source = 'vault'),"
            " vault_skipped_count = ?, vault_warning_count = ? WHERE id = ?",
            (utc_now(), len(job.skipped), len(noted), job.campaign_id),
        )


def inside(path: str, folders: list[str]) -> bool:
    """Whether a note path is in one of these folders ("" is the whole vault)."""
    return any(not folder or path.startswith(f"{folder}/") for folder in folders)


@contextmanager
def write(jobs: ImportJobs, job: ImportJob, connection: sqlite3.Connection) -> Iterator[None]:
    """One short write transaction, taken only while the campaign still wants this job."""
    connection.execute("BEGIN IMMEDIATE")
    try:
        row = connection.execute(
            "SELECT vault_path, vault_excludes FROM campaigns WHERE id = ?", (job.campaign_id,)
        ).fetchone()
        wanted = row is not None and (row[0], json.loads(row[1])) == (
            job.vault_path,
            list(job.excludes),
        )
        if not wanted or job.stop_requested.is_set() or not jobs.is_current(job):
            raise Stopped
        yield
        connection.execute("COMMIT")
    except BaseException:
        connection.execute("ROLLBACK")
        raise


def stamp(content_hash: str, rules_key: str) -> str:
    """What an entry stores as its content_hash: the file's hash and the vault rules
    it was imported under. A note is unchanged only if both still match."""
    return f"{content_hash}:{rules_key}"


def file_hash(stored: str | None) -> str | None:
    """The file's own hash from a stored stamp (entries imported before stamps hold
    the bare hash), for spotting a renamed note by its content."""
    return stored.split(":", 1)[0] if stored else stored


def upsert(
    connection: sqlite3.Connection, campaign_id: int, note: VaultNote, rules_key: str
) -> None:
    """Save a note as a vault entry, adding it or updating the one from the same file, with its
    aliases, tags and links."""
    kind = classify(note.path, note.tags)
    now = utc_now()
    (entry_id,) = connection.execute(
        "INSERT INTO lore_entries (campaign_id, type, name, body, fields, dm_only, source,"
        " vault_file, content_hash, file_modified_at, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, 'vault', ?, ?, ?, ?, ?)"
        " ON CONFLICT (campaign_id, vault_file) DO UPDATE SET"
        " type = excluded.type, name = excluded.name, body = excluded.body,"
        " fields = excluded.fields, dm_only = excluded.dm_only,"
        " content_hash = excluded.content_hash, file_modified_at = excluded.file_modified_at,"
        " updated_at = excluded.updated_at"
        " RETURNING id",
        (
            campaign_id,
            kind.type,
            note.title,
            note.body,
            json.dumps([{"key": key, "value": value} for key, value in note.fields]),
            int(kind.dm_only),
            note.path,
            stamp(note.content_hash, rules_key),
            note.modified_at.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            now,
            now,
        ),
    ).fetchone()
    set_aliases(connection, entry_id, note.aliases)
    set_tags(connection, campaign_id, entry_id, note.tags)
    set_links(connection, entry_id, note.links)
    index_entry(connection, entry_id)


def set_links(connection: sqlite3.Connection, entry_id: int, links: list[Link]) -> None:
    """Replace the entry's outgoing links, unresolved; resolve_links() points them."""
    connection.execute("DELETE FROM lore_links WHERE from_entry = ?", (entry_id,))
    connection.executemany(
        "INSERT INTO lore_links (from_entry, position, target, heading, shown, embed)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        [
            (entry_id, position, link.target, link.heading, link.shown, int(link.embed))
            for position, link in enumerate(link for link in links if is_note_target(link.target))
        ],
    )


def resolve_links(connection: sqlite3.Connection, campaign_id: int) -> None:
    """Point every link in the campaign's vault notes at the note it names now. Run
    after each import, so links follow notes that were added, renamed or deleted."""
    notes = dict(
        connection.execute(
            "SELECT vault_file, id FROM lore_entries WHERE campaign_id = ? AND source = 'vault'",
            (campaign_id,),
        ).fetchall()
    )
    index = NoteIndex(notes)
    changes = []
    for from_entry, position, target, current in connection.execute(
        "SELECT l.from_entry, l.position, l.target, l.to_entry FROM lore_links l"
        " JOIN lore_entries e ON e.id = l.from_entry WHERE e.campaign_id = ?",
        (campaign_id,),
    ).fetchall():
        # [[#Heading]] is a link within the note itself.
        resolved = index.resolve(target) if target else from_entry
        if resolved != current:
            changes.append((resolved, from_entry, position))
    connection.executemany(
        "UPDATE lore_links SET to_entry = ? WHERE from_entry = ? AND position = ?", changes
    )
