"""The campaign every case is asked about: the fixture vault, imported and indexed
by LoreIQ's own import and indexer, in a database of the eval set's own. The
database is kept between runs, so a run only re-reads changed notes and embeds
new chunks."""

import asyncio
import sqlite3
from pathlib import Path

from loreiq_core.campaigns import Campaign, fetch
from loreiq_core.db import connect, database_path, migrate, utc_now
from loreiq_core.models import EmbedModel
from loreiq_core.search_index import Indexer
from loreiq_core.vault_import import ImportJobs

NAME = "Vellmark"
# Read by the model like any campaign's description.
DESCRIPTION = (
    "A low-magic campaign on the cold coast of Vellmark. The party is in the port of "
    "Brinemoor, chasing the thieves who stole the Lantern of Still Water."
)
IMPORT_TIMEOUT_SECONDS = 600


class SetupError(RuntimeError):
    """The fixture campaign couldn't be imported or indexed."""


async def prepare(
    data_dir: Path, vault: Path, embedder: EmbedModel, embed_model: str
) -> tuple[Path, Campaign]:
    """The database and the fixture campaign, imported and fully embedded."""
    db_path = database_path(data_dir)
    migrate(db_path)
    campaign_id = save_campaign(db_path, vault.resolve())

    jobs = ImportJobs(db_path)
    job = jobs.start(campaign_id, str(vault.resolve()), [])
    if not await asyncio.to_thread(job.finished.wait, IMPORT_TIMEOUT_SECONDS):
        jobs.shutdown()
        raise SetupError(f"importing the fixture vault took over {IMPORT_TIMEOUT_SECONDS} s")
    if job.state != "done":
        raise SetupError(f"importing the fixture vault failed: {job.error or job.state}")

    indexer = Indexer(db_path, embedder, embed_model)
    await indexer.index_pass()
    if indexer.problem:
        raise SetupError(f"indexing the fixture vault failed: {indexer.problem}")

    connection = connect(db_path)
    try:
        return db_path, fetch(connection, campaign_id)
    finally:
        connection.close()


def save_campaign(db_path: Path, vault: Path) -> int:
    """The fixture campaign's id, creating it, or pointing it at `vault` again (the
    repo may have moved since the last run)."""
    connection = connect(db_path)
    try:
        now = utc_now()
        row = connection.execute("SELECT id FROM campaigns WHERE name = ?", (NAME,)).fetchone()
        if row is None:
            cursor = connection.execute(
                "INSERT INTO campaigns (name, description, created_at, updated_at, vault_path)"
                " VALUES (?, ?, ?, ?, ?)",
                (NAME, DESCRIPTION, now, now, str(vault)),
            )
            campaign_id = cursor.lastrowid
        else:
            campaign_id = row[0]
            connection.execute(
                "UPDATE campaigns SET description = ?, vault_path = ?, updated_at = ? WHERE id = ?",
                (DESCRIPTION, str(vault), now, campaign_id),
            )
        connection.commit()
        assert isinstance(campaign_id, int)
        return campaign_id
    except sqlite3.Error as error:
        raise SetupError(f"the eval database can't be used: {error}") from error
    finally:
        connection.close()
