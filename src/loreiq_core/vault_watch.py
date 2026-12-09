"""Watching each campaign's vault while LoreIQ runs, and importing it again when
its notes change.

A save in Obsidian, a rename, a delete or an iCloud sync shows up as file events.
Once the vault has been quiet for QUIET_MS, the campaign's import runs again:
unchanged notes are skipped by their hash, a renamed note keeps its entry, and a
deleted note's entry goes. A burst that never pauses still imports every
LONGEST_MS. At startup, every connected vault is imported once, which catches
what changed while LoreIQ wasn't running.

Events inside hidden folders (.obsidian's settings, .trash, iCloud's temporary
files) and files that aren't notes (images) don't count.
"""

import asyncio
import contextlib
import json
import logging
from collections.abc import Callable
from pathlib import Path

from watchfiles import Change, awatch

from loreiq_core.db import connect
from loreiq_core.vault_import import ImportJobs

logger = logging.getLogger(__name__)

QUIET_MS = 2_000  # how long the vault must be quiet before it's imported again
LONGEST_MS = 10_000  # the longest a burst of changes waits
RETRY_SECONDS = 30.0  # after the watch fails (the folder is gone, say), try again


def note_filter(root: Path) -> Callable[[Change, str], bool]:
    """Which file events mean the vault's notes may have changed."""

    def counts(change: Change, raw: str) -> bool:
        """Whether a change can affect the notes: a Markdown file, a folder, or any deletion,
        outside hidden folders."""
        try:
            relative = Path(raw).relative_to(root)
        except ValueError:
            return False
        if any(part.startswith(".") for part in relative.parts):
            return False
        if relative.name.lower().endswith(".md"):
            return True
        # A folder renamed or deleted moves or removes the notes in it. A deleted
        # path can't be checked, so any deletion counts (an image's costs one
        # import that finds nothing changed).
        return change == Change.deleted or Path(raw).is_dir()

    return counts


class VaultWatcher:
    """One watch per campaign with a vault, on the app's event loop. refresh()
    (from any thread) brings the watches in line with the campaigns' settings."""

    def __init__(self, db_path: Path, jobs: ImportJobs, watch=awatch) -> None:
        """A watcher for the campaigns' vaults; tests can give it their own watch function."""
        self.db_path = db_path
        self.jobs = jobs
        self.watch = watch  # tests pass their own
        self.loop: asyncio.AbstractEventLoop | None = None
        self.watches: dict[int, tuple[str, asyncio.Task, asyncio.Event]] = {}

    def start(self) -> None:
        """Watch every connected vault, and import each once to catch up."""
        self.loop = asyncio.get_running_loop()
        for campaign_id, path, excludes in self.vaults():
            self.jobs.start_unless_running(campaign_id, path, excludes)
        self.sync()

    async def stop(self) -> None:
        """Stop every watch and wait for them to end."""
        tasks = []
        for _, task, stopping in self.watches.values():
            stopping.set()
            task.cancel()
            tasks.append(task)
        self.watches.clear()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    def refresh(self) -> None:
        """A vault was connected, changed or disconnected, or a campaign deleted.
        Safe to call from any thread, or before start and after stop."""
        if self.loop is None:
            return
        with contextlib.suppress(RuntimeError):  # the loop has closed
            self.loop.call_soon_threadsafe(self.sync)

    def sync(self) -> None:
        """Match the watches to the campaigns' vault folders: stop the ones whose folder changed or
        went, start the new ones."""
        wanted = {campaign_id: path for campaign_id, path, _ in self.vaults()}
        for campaign_id, (path, task, stopping) in list(self.watches.items()):
            if wanted.get(campaign_id) != path:
                stopping.set()
                task.cancel()
                del self.watches[campaign_id]
        for campaign_id, path in wanted.items():
            if campaign_id not in self.watches:
                stopping = asyncio.Event()
                task = asyncio.get_running_loop().create_task(
                    self.follow(campaign_id, path, stopping), name=f"vault-watch-{campaign_id}"
                )
                self.watches[campaign_id] = (path, task, stopping)

    def vaults(self) -> list[tuple[int, str, list[str]]]:
        """Each campaign with a vault: its id, folder and excludes."""
        db = connect(self.db_path)
        try:
            return [
                (row["id"], row["vault_path"], json.loads(row["vault_excludes"]))
                for row in db.execute(
                    "SELECT id, vault_path, vault_excludes FROM campaigns"
                    " WHERE vault_path IS NOT NULL"
                )
            ]
        finally:
            db.close()

    async def follow(self, campaign_id: int, path: str, stopping: asyncio.Event) -> None:
        """Watch a vault and import again after each burst of changes. A watch that fails is
        retried, and imports once more when the folder is back."""
        root = Path(path)
        missed = False  # the watch failed: changes since then went unseen
        while not stopping.is_set():
            try:
                if missed and root.is_dir():
                    logger.info("vault for campaign %d is back, importing again", campaign_id)
                    await asyncio.to_thread(self.reimport, campaign_id, path)
                    missed = False
                async for changes in self.watch(
                    root,
                    watch_filter=note_filter(root),
                    step=QUIET_MS,
                    debounce=LONGEST_MS,
                    stop_event=stopping,
                    ignore_permission_denied=True,
                ):
                    logger.info(
                        "vault for campaign %d: %d changes, importing again",
                        campaign_id,
                        len(changes),
                    )
                    await asyncio.to_thread(self.reimport, campaign_id, path)
                return  # stopped
            except asyncio.CancelledError:
                raise
            except Exception as error:  # the folder vanished, an unplugged drive...
                logger.warning("can't watch the vault for campaign %d: %s", campaign_id, error)
                missed = True
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(stopping.wait(), RETRY_SECONDS)

    def reimport(self, campaign_id: int, path: str) -> None:
        """Import again with the campaign's current settings, replacing a running
        import (it may have read the notes before they changed)."""
        with self.jobs.settings_lock:
            for current_id, current_path, excludes in self.vaults():
                if current_id == campaign_id and current_path == path:
                    self.jobs.start(campaign_id, path, excludes)
