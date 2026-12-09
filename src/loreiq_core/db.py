"""The SQLite database: opening connections and applying migrations.

Each schema change is a numbered file in migrations/ (0001_name.sql, ...).
SQLite keeps one integer in the file header, `user_version`, which records the
last migration applied. migrate() runs at startup and applies the rest.
"""

import logging
import re
import sqlite3
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from importlib.resources import files
from pathlib import Path

import sqlite_vec
from fastapi import Request

logger = logging.getLogger(__name__)

DB_FILENAME = "loreiq.db"
BACKUP_FOLDER = "backups"
# How long a connection waits for another one's write lock before failing.
BUSY_TIMEOUT_SECONDS = 5.0

MIGRATION_NAME = re.compile(r"^(\d{4})_[a-z0-9_]+\.sql$")


class DatabaseError(RuntimeError):
    """The database can't be used as it is. The message says why and what to do."""


@dataclass(frozen=True)
class Migration:
    version: int
    name: str
    sql: str


def load_migrations(folder=None) -> list[Migration]:
    """The migration files in version order. Versions must run 1, 2, 3... with no gaps,
    so a missing or misnamed file fails loudly instead of being skipped."""
    folder = folder if folder is not None else files("loreiq_core") / "migrations"
    found = []
    for item in folder.iterdir():
        if not item.name.endswith(".sql"):
            continue
        match = MIGRATION_NAME.match(item.name)
        if not match:
            raise DatabaseError(f"Migration file name not understood: {item.name}")
        found.append(Migration(int(match[1]), item.name, item.read_text(encoding="utf-8")))
    found.sort(key=lambda migration: migration.version)
    for expected, migration in enumerate(found, start=1):
        if migration.version != expected:
            raise DatabaseError(f"Migrations must be numbered without gaps; {migration.name}")
    return found


def connect(path: Path) -> sqlite3.Connection:
    """A connection with LoreIQ's settings. Writes happen in a transaction that
    commit() makes permanent; close the connection when done. Code that opens its
    own transactions sets `autocommit = True` and starts each with BEGIN IMMEDIATE."""
    # check_same_thread=False: FastAPI may run a request's dependency and its route
    # on different worker threads. One request still uses its connection one step
    # at a time, which is what SQLite needs.
    #
    # isolation_level="IMMEDIATE": the first INSERT, UPDATE or DELETE opens the
    # transaction with BEGIN IMMEDIATE, taking the write lock before anything is
    # read, and reads before it run on their own. In WAL mode a transaction that
    # has read can't wait for the write lock: SQLite refuses at once while another
    # connection writes (the vault import, the search indexer). Even a statement
    # that only writes reads first when it touches the FTS5 table (its settings).
    connection = sqlite3.connect(
        path,
        timeout=BUSY_TIMEOUT_SECONDS,
        isolation_level="IMMEDIATE",
        check_same_thread=False,
    )
    connection.row_factory = sqlite3.Row
    # sqlite-vec, for the search index's vector table (search_index.py). Loading
    # stays switched off otherwise, so SQL can't load anything else.
    connection.enable_load_extension(True)
    try:
        sqlite_vec.load(connection)
    finally:
        connection.enable_load_extension(False)
    # SQLite ignores foreign keys unless asked, on every connection. It must be
    # set outside a transaction: no statement before it has opened one.
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def user_version(connection: sqlite3.Connection) -> int:
    """The schema version SQLite has recorded (PRAGMA user_version), the last migration applied."""
    return connection.execute("PRAGMA user_version").fetchone()[0]


def migrate(path: Path, migrations: list[Migration] | None = None) -> int:
    """Bring the database at `path` up to the newest migration, creating it if needed.
    Backs it up first when it already has a schema. Returns the version it ends at."""
    migrations = load_migrations() if migrations is None else migrations
    latest = migrations[-1].version if migrations else 0
    path.parent.mkdir(parents=True, exist_ok=True)

    connection = sqlite3.connect(path, timeout=BUSY_TIMEOUT_SECONDS, autocommit=True)
    try:
        enable_wal(connection)
        current = user_version(connection)
        if current > latest:
            raise DatabaseError(
                f"{path} was created by a newer version of LoreIQ (schema version "
                f"{current}; this version knows up to {latest}). Update LoreIQ to use it."
            )
        pending = [migration for migration in migrations if migration.version > current]
        if not pending:
            return current
        if current > 0:
            backup(connection, path.parent / BACKUP_FOLDER, current)
        for migration in pending:
            apply(connection, migration)
        return user_version(connection)
    finally:
        connection.close()


def enable_wal(connection: sqlite3.Connection) -> None:
    """Switch the file to WAL, so readers don't wait for writers. It's stored in the
    file, so after the first time this only checks."""
    # Changing the journal mode needs the file to itself, and SQLite doesn't apply
    # the busy timeout to it: a second process starting at the same moment gets
    # "database is locked" at once. Retry for as long as the busy timeout allows.
    deadline = time.monotonic() + BUSY_TIMEOUT_SECONDS
    while True:
        try:
            if connection.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
                connection.execute("PRAGMA journal_mode = WAL")
            return
        except sqlite3.OperationalError as error:
            if "locked" not in str(error) or time.monotonic() > deadline:
                raise
            time.sleep(0.05)


def apply(connection: sqlite3.Connection, migration: Migration) -> None:
    """Run one migration and record it, all in one transaction."""
    # IMMEDIATE takes the write lock now, so two LoreIQ processes starting at once
    # can't both apply the same migration: the second waits, then sees it's done.
    connection.execute("BEGIN IMMEDIATE")
    try:
        if user_version(connection) >= migration.version:
            connection.execute("COMMIT")
            return
        # With autocommit on and a transaction open, executescript runs inside it.
        connection.executescript(migration.sql)
        connection.execute(f"PRAGMA user_version = {migration.version}")
        connection.execute("COMMIT")
    except sqlite3.Error as error:
        if connection.in_transaction:
            connection.execute("ROLLBACK")
        raise DatabaseError(f"Migration {migration.name} failed: {error}") from error
    logger.info("database migrated to version %d (%s)", migration.version, migration.name)


def backup(connection: sqlite3.Connection, folder: Path, version: int) -> Path:
    """Copy the database (safely, even while in use) before changing its schema."""
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    target = folder / f"loreiq-v{version}-{stamp}.db"
    destination = sqlite3.connect(target)
    try:
        connection.backup(destination)
    finally:
        destination.close()
    logger.info("database backed up to %s before migrating", target)
    return target


def database_path(data_dir: Path) -> Path:
    """Where the database file lives in the data folder."""
    return data_dir / DB_FILENAME


def get_db(request: Request) -> Iterator[sqlite3.Connection]:
    """FastAPI dependency: a connection for one request. Routes call commit() to keep
    their writes; anything not committed is rolled back when the request ends."""
    connection = connect(request.app.state.db_path)
    try:
        yield connection
    finally:
        connection.close()


def utc_now() -> str:
    """The current time as stored in the database: UTC, ISO 8601, milliseconds."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
