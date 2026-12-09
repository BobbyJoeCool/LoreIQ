"""The database: connections, migrations in order, backups before migrating, and refusing a
newer schema."""

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager

import pytest

from loreiq_core import db, search_index
from loreiq_core.db import DatabaseError, Migration

NOW = "2026-12-04T12:00:00Z"
TABLES = {"campaigns", "lore_entries", "lore_aliases", "tags", "lore_entry_tags"}


@contextmanager
def raw(path) -> Iterator[sqlite3.Connection]:
    """A plain connection that commits and closes (sqlite3's own `with` only commits)."""
    connection = sqlite3.connect(path)
    try:
        yield connection
        connection.commit()
    finally:
        connection.close()


@pytest.fixture
def path(tmp_path):
    return tmp_path / "data" / db.DB_FILENAME


def tables(path) -> set[str]:
    with raw(path) as connection:
        rows = connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        return {name for (name,) in rows}


def version_of(path) -> int:
    with raw(path) as connection:
        return connection.execute("PRAGMA user_version").fetchone()[0]


def backups(path) -> list:
    folder = path.parent / db.BACKUP_FOLDER
    return sorted(folder.iterdir()) if folder.exists() else []


def numbered(*sqls: str) -> list[Migration]:
    return [Migration(n, f"{n:04d}_test.sql", sql) for n, sql in enumerate(sqls, start=1)]


# --- Migrating -------------------------------------------------------------------------


def test_a_fresh_database_gets_every_migration(path):
    latest = db.load_migrations()[-1].version

    assert db.migrate(path) == latest
    assert version_of(path) == latest
    assert tables(path) >= TABLES | {"lore_links", "lore_chunks", "lore_chunks_fts", "search_index"}


def test_migrating_again_changes_nothing(path):
    db.migrate(path)
    before = path.read_bytes()

    assert db.migrate(path) == db.load_migrations()[-1].version
    assert backups(path) == []
    assert path.read_bytes() == before


def test_migrations_apply_in_order_from_the_current_version(path):
    db.migrate(path, numbered("CREATE TABLE a (x)"))

    version = db.migrate(path, numbered("CREATE TABLE a (x)", "ALTER TABLE a ADD COLUMN y"))

    assert version == 2
    with raw(path) as connection:
        columns = [row[1] for row in connection.execute("PRAGMA table_info(a)")]
    assert columns == ["x", "y"]


def test_a_failing_migration_rolls_back_and_keeps_the_version(path):
    db.migrate(path, numbered("CREATE TABLE a (x)"))
    broken = numbered("CREATE TABLE a (x)", "CREATE TABLE b (x); THIS IS NOT SQL;")

    with pytest.raises(DatabaseError, match="0002_test.sql failed"):
        db.migrate(path, broken)

    assert version_of(path) == 1
    assert "b" not in tables(path)


def test_an_existing_database_is_backed_up_before_migrating(path):
    db.migrate(path, numbered("CREATE TABLE a (x)"))
    with raw(path) as connection:
        connection.execute("INSERT INTO a VALUES ('kept')")

    db.migrate(path, numbered("CREATE TABLE a (x)", "DROP TABLE a"))

    (copy,) = backups(path)
    assert copy.name.startswith("loreiq-v1-")
    with raw(copy) as connection:
        assert connection.execute("SELECT x FROM a").fetchall() == [("kept",)]
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 1


def test_a_brand_new_database_is_not_backed_up(path):
    db.migrate(path)

    assert backups(path) == []


def test_a_database_from_a_newer_version_is_refused(path):
    db.migrate(path, numbered("CREATE TABLE a (x)"))
    with raw(path) as connection:
        connection.execute("PRAGMA user_version = 99")

    with pytest.raises(DatabaseError, match="newer version of LoreIQ"):
        db.migrate(path, numbered("CREATE TABLE a (x)"))

    assert version_of(path) == 99


def test_two_processes_starting_at_once_both_succeed(path):
    """The E2E stack starts two API instances on one data folder at the same time."""
    results, errors = [], []

    def run():
        try:
            results.append(db.migrate(path))
        except Exception as error:  # noqa: BLE001 - collected for the assertion
            errors.append(error)

    threads = [threading.Thread(target=run) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert set(results) == {db.load_migrations()[-1].version}


def test_a_migration_another_process_already_applied_is_skipped(path):
    db.migrate(path)
    connection = sqlite3.connect(path, autocommit=True)
    try:
        db.apply(connection, db.load_migrations()[0])  # would fail if it ran again
    finally:
        connection.close()

    assert version_of(path) == db.load_migrations()[-1].version


@pytest.fixture
def locked_file(tmp_path):
    """A database (not yet WAL) that another connection holds an exclusive lock on."""
    target = tmp_path / "locked.db"
    holder = sqlite3.connect(target, autocommit=True, check_same_thread=False)
    holder.execute("CREATE TABLE t (x)")
    holder.execute("BEGIN EXCLUSIVE")
    yield target, holder
    if holder.in_transaction:
        holder.execute("ROLLBACK")
    holder.close()


def test_switching_to_wal_waits_for_another_process_to_finish(locked_file):
    target, holder = locked_file
    threading.Timer(0.3, lambda: holder.execute("COMMIT")).start()
    connection = sqlite3.connect(target, autocommit=True, timeout=0.1)
    try:
        db.enable_wal(connection)

        assert connection.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    finally:
        connection.close()


def test_switching_to_wal_gives_up_after_the_busy_timeout(locked_file, monkeypatch):
    target, _ = locked_file
    monkeypatch.setattr(db, "BUSY_TIMEOUT_SECONDS", 0.2)
    connection = sqlite3.connect(target, autocommit=True, timeout=0.05)
    try:
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            db.enable_wal(connection)
    finally:
        connection.close()


def test_the_database_uses_wal(path):
    db.migrate(path)

    with raw(path) as connection:
        assert connection.execute("PRAGMA journal_mode").fetchone()[0] == "wal"


# --- Loading migration files -----------------------------------------------------------


def test_migration_files_load_in_version_order(tmp_path):
    (tmp_path / "0002_second.sql").write_text("SELECT 2")
    (tmp_path / "0001_first.sql").write_text("SELECT 1")
    (tmp_path / "README.md").write_text("not a migration")

    loaded = db.load_migrations(tmp_path)

    assert [(m.version, m.name, m.sql) for m in loaded] == [
        (1, "0001_first.sql", "SELECT 1"),
        (2, "0002_second.sql", "SELECT 2"),
    ]


@pytest.mark.parametrize(
    ("names", "message"),
    [
        (["0001_first.sql", "0003_third.sql"], "without gaps"),
        (["0002_second.sql"], "without gaps"),
        (["1_first.sql"], "not understood"),
        (["0001 First.sql"], "not understood"),
    ],
)
def test_badly_numbered_or_named_migrations_fail_loudly(tmp_path, names, message):
    for name in names:
        (tmp_path / name).write_text("SELECT 1")

    with pytest.raises(DatabaseError, match=message):
        db.load_migrations(tmp_path)


def test_the_shipped_migrations_are_numbered_from_one():
    migrations = db.load_migrations()

    assert [m.version for m in migrations] == list(range(1, len(migrations) + 1))
    assert migrations[0].name == "0001_campaigns_and_lore.sql"


# --- Connections and the schema --------------------------------------------------------


@pytest.fixture
def connection(path):
    db.migrate(path)
    connection = db.connect(path)
    yield connection
    connection.close()


def add_campaign(connection, name="Zaonus") -> int:
    cursor = connection.execute(
        "INSERT INTO campaigns (name, created_at, updated_at) VALUES (?, ?, ?)", (name, NOW, NOW)
    )
    return cursor.lastrowid


def add_entry(connection, campaign_id, **values) -> int:
    row = {"type": "npc", "name": "Borin", "created_at": NOW, "updated_at": NOW} | values
    columns = ", ".join(["campaign_id", *row])
    marks = ", ".join("?" * (len(row) + 1))
    cursor = connection.execute(
        f"INSERT INTO lore_entries ({columns}) VALUES ({marks})", (campaign_id, *row.values())
    )
    return cursor.lastrowid


def count(connection, table) -> int:
    return connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]


def test_connections_enforce_foreign_keys(connection):
    assert connection.execute("PRAGMA foreign_keys").fetchone()[0] == 1

    with pytest.raises(sqlite3.IntegrityError):
        add_entry(connection, campaign_id=999)


def test_connections_return_rows_by_column_name(connection):
    campaign_id = add_campaign(connection)

    row = connection.execute("SELECT * FROM campaigns WHERE id = ?", (campaign_id,)).fetchone()

    assert row["name"] == "Zaonus"
    assert row["description"] == ""
    assert row["last_opened_at"] is None


def test_writes_are_kept_only_when_committed(connection, path):
    add_campaign(connection)
    connection.rollback()
    add_campaign(connection, "Kept")
    connection.commit()

    with raw(path) as other:
        assert other.execute("SELECT name FROM campaigns").fetchall() == [("Kept",)]


def test_a_write_waits_for_another_connections_write_to_finish(connection, path):
    # A fresh connection's first statement reads the schema. If that read opened a
    # transaction, SQLite would refuse the write at once while another connection
    # writes (the import job, the search indexer) instead of waiting its turn.
    other = db.connect(path)
    other.execute(
        "INSERT INTO campaigns (name, created_at, updated_at) VALUES ('A', ?, ?)", (NOW, NOW)
    )
    timer = threading.Timer(0.3, other.commit)
    timer.start()
    try:
        writer = db.connect(path)
        try:
            add_campaign(writer, "B")
            writer.commit()
        finally:
            writer.close()
    finally:
        timer.join()
        other.close()

    assert count(connection, "campaigns") == 2


def test_deleting_an_entry_waits_for_another_connections_write(connection, path):
    # Deleting an entry deletes its chunks, and a trigger their keyword rows (FTS5).
    # Preparing that reads FTS5's settings: a read before the write.
    entry_id = add_entry(connection, add_campaign(connection))
    search_index.index_entry(connection, entry_id)
    connection.commit()
    other = db.connect(path)
    add_campaign(other, "Written meanwhile")
    timer = threading.Timer(0.3, other.commit)
    timer.start()
    try:
        writer = db.connect(path)
        try:
            writer.execute("DELETE FROM lore_entries WHERE id = ?", (entry_id,))
            writer.commit()
        finally:
            writer.close()
    finally:
        timer.join()
        other.close()

    assert count(connection, "lore_entries") == 0
    assert count(connection, "lore_chunks_fts") == 0


def test_a_read_before_a_write_doesnt_make_the_write_fail(connection, path):
    connection.execute("SELECT count(*) FROM campaigns").fetchone()
    other = db.connect(path)
    try:
        add_campaign(other, "Committed meanwhile")
        other.commit()
    finally:
        other.close()

    add_campaign(connection)
    connection.commit()

    assert count(connection, "campaigns") == 2


def test_deleting_a_campaign_deletes_its_lore_aliases_and_tags(connection):
    campaign_id = add_campaign(connection)
    other_id = add_campaign(connection, "Other world")
    entry_id = add_entry(connection, campaign_id)
    add_entry(connection, other_id)
    connection.execute("INSERT INTO lore_aliases VALUES (?, 'the Smith')", (entry_id,))
    tag_id = connection.execute(
        "INSERT INTO tags (campaign_id, name) VALUES (?, 'blacksmith')", (campaign_id,)
    ).lastrowid
    connection.execute("INSERT INTO lore_entry_tags VALUES (?, ?)", (entry_id, tag_id))

    connection.execute("DELETE FROM campaigns WHERE id = ?", (campaign_id,))

    assert count(connection, "lore_entries") == 1  # the other campaign's entry stays
    assert count(connection, "lore_aliases") == 0
    assert count(connection, "tags") == 0
    assert count(connection, "lore_entry_tags") == 0


def test_campaign_names_are_unique_ignoring_case(connection):
    add_campaign(connection, "Zaonus")

    with pytest.raises(sqlite3.IntegrityError):
        add_campaign(connection, "ZAONUS")


def test_lore_names_may_repeat(connection):
    campaign_id = add_campaign(connection)
    add_entry(connection, campaign_id, name="Tom")
    add_entry(connection, campaign_id, name="Tom")

    assert count(connection, "lore_entries") == 2


@pytest.mark.parametrize(
    "type_",
    ["npc", "pc", "location", "faction", "item", "deity", "quest", "recap", "lore", "other"],
)
def test_every_lore_type_is_accepted(connection, type_):
    add_entry(connection, add_campaign(connection), type=type_)


@pytest.mark.parametrize(
    "values",
    [
        {"type": "dragon"},
        {"source": "imported"},
        {"source": "vault"},  # a vault entry must say which file it came from
        {"vault_file": "People/Borin.md"},  # ...and a manual one can't
        {"dm_only": 2},
        {"fields": "not json"},
        {"fields": '{"Race": "Dwarf"}'},  # fields are an ordered list, not an object
    ],
)
def test_the_database_rejects_values_the_api_should_never_send(connection, values):
    campaign_id = add_campaign(connection)

    with pytest.raises(sqlite3.IntegrityError):
        add_entry(connection, campaign_id, **values)


def test_fields_keep_their_order(connection):
    fields = '[{"key": "Race", "value": "Dwarf"}, {"key": "Age", "value": "140"}]'
    entry_id = add_entry(connection, add_campaign(connection), fields=fields)

    stored = connection.execute("SELECT fields FROM lore_entries WHERE id = ?", (entry_id,))

    assert stored.fetchone()[0] == fields


def test_an_alias_appears_once_per_entry_ignoring_case(connection):
    entry_id = add_entry(connection, add_campaign(connection))
    connection.execute("INSERT INTO lore_aliases VALUES (?, 'the Smith')", (entry_id,))

    with pytest.raises(sqlite3.IntegrityError):
        connection.execute("INSERT INTO lore_aliases VALUES (?, 'THE SMITH')", (entry_id,))


def test_tag_names_are_unique_per_campaign_ignoring_case(connection):
    first, second = add_campaign(connection), add_campaign(connection, "Other world")
    insert = "INSERT INTO tags (campaign_id, name) VALUES (?, ?)"
    connection.execute(insert, (first, "Tavern"))
    connection.execute(insert, (second, "tavern"))  # another campaign: fine

    with pytest.raises(sqlite3.IntegrityError):
        connection.execute(insert, (first, "TAVERN"))


def test_lookups_use_their_indexes(connection):
    plan = connection.execute(
        "EXPLAIN QUERY PLAN SELECT entry_id FROM lore_aliases WHERE alias = ? COLLATE NOCASE",
        ("the smith",),
    ).fetchall()

    assert "lore_aliases_by_alias" in " ".join(row["detail"] for row in plan)


def test_utc_now_is_iso_with_milliseconds_and_sorts_as_text():
    first = db.utc_now()
    second = db.utc_now()

    assert len(first) == len("2026-12-04T14:03:22.123Z")
    assert first.endswith("Z")
    assert first <= second


# --- Ids are never reused (migration 0002) ---------------------------------------------


def test_a_deleted_campaigns_id_is_never_reused(connection):
    first = add_campaign(connection, "First")
    newest = add_campaign(connection, "Newest")
    connection.execute("DELETE FROM campaigns WHERE id = ?", (newest,))

    replacement = add_campaign(connection, "Replacement")

    assert replacement not in (first, newest)


def test_a_deleted_entrys_id_is_never_reused(connection):
    campaign_id = add_campaign(connection)
    newest = add_entry(connection, campaign_id, name="Borin")
    connection.execute("DELETE FROM lore_entries WHERE id = ?", (newest,))

    assert add_entry(connection, campaign_id, name="Mara") != newest


def test_migration_2_keeps_every_row_and_link(path):
    """A database made by version 1 comes through the table rebuild intact."""
    db.migrate(path, db.load_migrations()[:1])
    with raw(path) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute(
            "INSERT INTO campaigns (id, name, description, created_at, updated_at,"
            " last_opened_at) VALUES (3, 'Zaonus', 'Grim.', ?, ?, ?)",
            (NOW, NOW, NOW),
        )
        connection.execute(
            "INSERT INTO lore_entries (id, campaign_id, type, name, body, fields, dm_only,"
            " created_at, updated_at) VALUES (7, 3, 'npc', 'Borin', 'A smith.',"
            ' \'[{"key": "Race", "value": "Dwarf"}]\', 1, ?, ?)',
            (NOW, NOW),
        )
        connection.execute("INSERT INTO lore_aliases VALUES (7, 'the Smith')")
        connection.execute("INSERT INTO tags (id, campaign_id, name) VALUES (4, 3, 'dwarf')")
        connection.execute("INSERT INTO lore_entry_tags VALUES (7, 4)")
        before = {
            table: connection.execute(f"SELECT * FROM {table}").fetchall() for table in TABLES
        }

    db.migrate(path, db.load_migrations()[:2])

    with raw(path) as connection:
        after = {table: connection.execute(f"SELECT * FROM {table}").fetchall() for table in TABLES}
        assert after == before
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        # The rebuilt tables keep their constraints and indexes, and the links still
        # cascade: deleting the campaign takes everything with it.
        connection.execute("PRAGMA foreign_keys = ON")
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                "INSERT INTO campaigns (name, created_at, updated_at) VALUES ('zaonus', ?, ?)",
                (NOW, NOW),
            )
        connection.execute("DELETE FROM campaigns WHERE id = 3")
        left = {t: connection.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in TABLES}
        assert set(left.values()) == {0}


# --- Vault columns (migration 0003) ------------------------------------------------------


def add_vault_entry(connection, campaign_id, vault_file, **values) -> int:
    return add_entry(connection, campaign_id, source="vault", vault_file=vault_file, **values)


def test_a_vault_file_is_unique_per_campaign(connection):
    first, second = add_campaign(connection), add_campaign(connection, "Other world")
    add_vault_entry(connection, first, "People/Borin.md")
    add_vault_entry(connection, second, "People/Borin.md")  # another campaign: fine

    with pytest.raises(sqlite3.IntegrityError):
        add_vault_entry(connection, first, "People/Borin.md")


def test_manual_entries_need_no_vault_file(connection):
    campaign_id = add_campaign(connection)
    add_entry(connection, campaign_id)
    add_entry(connection, campaign_id)

    assert count(connection, "lore_entries") == 2


def test_vault_excludes_must_be_a_json_list(connection):
    campaign_id = add_campaign(connection)

    with pytest.raises(sqlite3.IntegrityError):
        connection.execute(
            "UPDATE campaigns SET vault_excludes = '\"Drafts\"' WHERE id = ?", (campaign_id,)
        )


def version_2_database(path) -> None:
    """A database made by version 2, with a campaign, an entry, an alias and a tag,
    whose newest entry (id 9) was deleted."""
    db.migrate(path, db.load_migrations()[:2])
    with raw(path) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute(
            "INSERT INTO campaigns (id, name, description, created_at, updated_at,"
            " last_opened_at) VALUES (3, 'Zaonus', 'Grim.', ?, ?, ?)",
            (NOW, NOW, NOW),
        )
        for entry_id in (7, 9):
            connection.execute(
                "INSERT INTO lore_entries (id, campaign_id, type, name, body, fields, dm_only,"
                " created_at, updated_at) VALUES (?, 3, 'npc', 'Borin', 'A smith.',"
                ' \'[{"key": "Race", "value": "Dwarf"}]\', 1, ?, ?)',
                (entry_id, NOW, NOW),
            )
        connection.execute("DELETE FROM lore_entries WHERE id = 9")
        connection.execute("INSERT INTO lore_aliases VALUES (7, 'the Smith')")
        connection.execute("INSERT INTO tags (id, campaign_id, name) VALUES (4, 3, 'dwarf')")
        connection.execute("INSERT INTO lore_entry_tags VALUES (7, 4)")


def test_migration_3_keeps_every_row_and_link(path):
    version_2_database(path)
    with raw(path) as connection:
        before = {
            table: connection.execute(f"SELECT * FROM {table}").fetchall() for table in TABLES
        }

    db.migrate(path, db.load_migrations()[:3])

    with raw(path) as connection:
        connection.row_factory = sqlite3.Row
        campaign = dict(connection.execute("SELECT * FROM campaigns").fetchone())
        entry = dict(connection.execute("SELECT * FROM lore_entries").fetchone())
        connection.row_factory = None
        assert campaign == {
            "id": 3, "name": "Zaonus", "description": "Grim.", "created_at": NOW,
            "updated_at": NOW, "last_opened_at": NOW, "vault_path": None,
            "vault_excludes": "[]", "vault_imported_at": None, "vault_note_count": None,
            "vault_skipped_count": None, "vault_warning_count": None,
        }  # fmt: skip
        assert entry == {
            "id": 7, "campaign_id": 3, "type": "npc", "name": "Borin", "body": "A smith.",
            "fields": '[{"key": "Race", "value": "Dwarf"}]', "dm_only": 1, "source": "manual",
            "vault_file": None, "content_hash": None, "file_modified_at": None,
            "created_at": NOW, "updated_at": NOW,
        }  # fmt: skip
        for table in TABLES - {"campaigns", "lore_entries"}:
            assert connection.execute(f"SELECT * FROM {table}").fetchall() == before[table]
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("DELETE FROM campaigns WHERE id = 3")
        left = {t: connection.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in TABLES}
        assert set(left.values()) == {0}


def test_migration_3_keeps_the_entry_id_counter(path):
    """Entry 9 was deleted before the rebuild; its id still isn't handed out again."""
    version_2_database(path)

    db.migrate(path, db.load_migrations()[:3])

    with raw(path) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        new_id = add_entry(connection, 3, name="Mara")
        assert new_id == 10


def test_migration_3_on_a_database_with_no_entries_ever(path):
    db.migrate(path, db.load_migrations()[:2])

    db.migrate(path, db.load_migrations()[:3])

    with raw(path) as connection:
        campaign_id = add_campaign(connection)
        assert add_entry(connection, campaign_id) == 1


# --- Links (migration 0004) --------------------------------------------------------------


def add_link(connection, from_entry, position, target, to_entry=None) -> None:
    connection.execute(
        "INSERT INTO lore_links (from_entry, position, target, to_entry) VALUES (?, ?, ?, ?)",
        (from_entry, position, target, to_entry),
    )


def test_deleting_a_note_deletes_its_links_and_unresolves_links_to_it(connection):
    campaign_id = add_campaign(connection)
    borin = add_vault_entry(connection, campaign_id, "Borin.md", name="Borin")
    town = add_vault_entry(connection, campaign_id, "Brinemoor.md", name="Brinemoor")
    add_link(connection, borin, 0, "Brinemoor", town)
    add_link(connection, town, 0, "Borin", borin)

    connection.execute("DELETE FROM lore_entries WHERE id = ?", (town,))

    rows = connection.execute("SELECT from_entry, target, to_entry FROM lore_links").fetchall()
    assert [tuple(row) for row in rows] == [(borin, "Brinemoor", None)]


def test_a_link_position_is_unique_per_note(connection):
    borin = add_vault_entry(connection, add_campaign(connection), "Borin.md")
    add_link(connection, borin, 0, "Brinemoor")

    with pytest.raises(sqlite3.IntegrityError):
        add_link(connection, borin, 0, "Northreach")


def test_migration_4_makes_the_next_import_read_every_note_again(path):
    db.migrate(path, db.load_migrations()[:3])
    with raw(path) as connection:
        connection.execute(
            "INSERT INTO campaigns (id, name, created_at, updated_at) VALUES (1, 'Z', ?, ?)",
            (NOW, NOW),
        )
        connection.execute(
            "INSERT INTO lore_entries (campaign_id, type, name, source, vault_file, content_hash,"
            " created_at, updated_at) VALUES (1, 'npc', 'Borin', 'vault', 'Borin.md', 'abc', ?, ?)",
            (NOW, NOW),
        )
        connection.execute(
            "INSERT INTO lore_entries (campaign_id, type, name, created_at, updated_at)"
            " VALUES (1, 'npc', 'Mara', ?, ?)",
            (NOW, NOW),
        )

    db.migrate(path, db.load_migrations()[:4])

    with raw(path) as connection:
        rows = connection.execute("SELECT name, content_hash FROM lore_entries ORDER BY id")
        assert rows.fetchall() == [("Borin", None), ("Mara", None)]
        assert connection.execute("SELECT count(*) FROM lore_links").fetchone()[0] == 0


# --- The search index (migration 0005) -------------------------------------------------


def test_migration_5_keeps_every_entry_and_leaves_them_to_be_indexed(path):
    db.migrate(path, db.load_migrations()[:4])
    with raw(path) as connection:
        connection.execute(
            "INSERT INTO campaigns (id, name, created_at, updated_at) VALUES (1, 'Z', ?, ?)",
            (NOW, NOW),
        )
        connection.execute(
            "INSERT INTO lore_entries (campaign_id, type, name, created_at, updated_at)"
            " VALUES (1, 'npc', 'Mara', ?, ?)",
            (NOW, NOW),
        )

    db.migrate(path, db.load_migrations()[:5])

    connection = db.connect(path)
    try:
        assert [tuple(r) for r in connection.execute("SELECT name FROM lore_entries")] == [
            ("Mara",)
        ]
        assert search_index.unindexed_entries(connection) == [1]
        assert search_index.vector_model(connection) is None
    finally:
        connection.close()


def test_a_chunks_keyword_row_goes_with_it(connection):
    entry_id = add_entry(connection, add_campaign(connection), body="The smith.")
    search_index.index_entry(connection, entry_id)
    assert count(connection, "lore_chunks_fts") == 1

    connection.execute("DELETE FROM lore_entries WHERE id = ?", (entry_id,))

    assert count(connection, "lore_chunks") == 0
    assert count(connection, "lore_chunks_fts") == 0


def test_a_deleted_chunks_id_is_never_reused(connection):
    # Its vector may still be waiting to be removed: a new chunk must not inherit it.
    campaign_id = add_campaign(connection)
    first_entry = add_entry(connection, campaign_id, body="One.")
    search_index.index_entry(connection, first_entry)
    (first,) = connection.execute("SELECT id FROM lore_chunks").fetchone()
    connection.execute("DELETE FROM lore_entries WHERE id = ?", (first_entry,))

    second_entry = add_entry(connection, campaign_id, body="Two.")
    search_index.index_entry(connection, second_entry)

    (second,) = connection.execute("SELECT id FROM lore_chunks").fetchone()
    assert second > first


def test_search_index_holds_one_row(connection):
    connection.execute("INSERT INTO search_index (id, model, dimensions) VALUES (1, 'm', 3)")

    with pytest.raises(sqlite3.IntegrityError):
        connection.execute("INSERT INTO search_index (id, model, dimensions) VALUES (2, 'm', 3)")


def test_connections_can_use_sqlite_vec_but_not_load_other_extensions(connection):
    assert connection.execute("SELECT vec_version()").fetchone()[0].startswith("v")

    with pytest.raises(sqlite3.OperationalError):
        connection.execute("SELECT load_extension('anything')")


# --- The search rules (migration 0006) -------------------------------------------------


def test_migration_6_starts_with_no_search_rules(path):
    db.migrate(path, db.load_migrations()[:6])

    with raw(path) as connection:
        assert connection.execute("SELECT count(*) FROM search_rules").fetchone()[0] == 0


def test_search_rules_hold_one_row(connection):
    connection.execute("INSERT INTO search_rules (id, rules) VALUES (1, 'abc')")

    with pytest.raises(sqlite3.IntegrityError):
        connection.execute("INSERT INTO search_rules (id, rules) VALUES (2, 'def')")


# --- The Live feed (migration 0007) -----------------------------------------------------


def add_day(connection, campaign_id, title=None):
    return connection.execute(
        "INSERT INTO live_days (campaign_id, title, started_at, updated_at) VALUES (?, ?, ?, ?)",
        (campaign_id, title, NOW, NOW),
    ).lastrowid


def add_card(connection, campaign_id, state="done", day_id=None):
    day_id = add_day(connection, campaign_id) if day_id is None else day_id
    return connection.execute(
        "INSERT INTO live_cards (campaign_id, day_id, button, reply, state, created_at)"
        " VALUES (?, ?, 'npc', '1. Mara', ?, '2026-12-05T00:00:00+00:00')",
        (campaign_id, day_id, state),
    ).lastrowid


def test_a_live_card_starts_with_no_input_and_no_sources(connection):
    card = add_card(connection, add_campaign(connection))
    row = connection.execute("SELECT input, sources FROM live_cards WHERE id = ?", (card,))
    assert tuple(row.fetchone()) == ("", '{"entries": [], "search_note": null}')


def test_a_live_card_is_done_or_stopped(connection):
    campaign = add_campaign(connection)
    add_card(connection, campaign, "stopped")
    with pytest.raises(sqlite3.IntegrityError):
        add_card(connection, campaign, "failed")


def test_deleting_a_campaign_deletes_its_live_cards(connection):
    campaign = add_campaign(connection)
    other = add_campaign(connection, "Vellmark")
    add_card(connection, campaign)
    add_card(connection, other)
    connection.execute("DELETE FROM campaigns WHERE id = ?", (campaign,))
    assert [row[0] for row in connection.execute("SELECT campaign_id FROM live_cards")] == [other]


def test_a_live_card_belongs_to_a_day(connection):
    campaign = add_campaign(connection)
    with pytest.raises(sqlite3.IntegrityError):
        connection.execute(
            "INSERT INTO live_cards (campaign_id, button, reply, state, created_at)"
            " VALUES (?, 'npc', '1. Mara', 'done', ?)",
            (campaign, NOW),
        )


def test_a_live_card_starts_not_cleared_and_a_day_untitled(connection):
    campaign = add_campaign(connection)
    day = add_day(connection, campaign)
    card = add_card(connection, campaign, day_id=day)
    assert (
        connection.execute("SELECT cleared_at FROM live_cards WHERE id = ?", (card,)).fetchone()[0]
        is None
    )
    assert (
        connection.execute("SELECT title FROM live_days WHERE id = ?", (day,)).fetchone()[0] is None
    )


def test_deleting_a_campaign_deletes_its_live_days(connection):
    campaign = add_campaign(connection)
    add_card(connection, campaign)
    connection.execute("DELETE FROM campaigns WHERE id = ?", (campaign,))
    assert connection.execute("SELECT count(*) FROM live_days").fetchone()[0] == 0


def test_live_card_ids_are_never_reused(connection):
    campaign = add_campaign(connection)
    first = add_card(connection, campaign)
    connection.execute("DELETE FROM live_cards")
    assert add_card(connection, campaign) == first + 1


def add_v9_card(connection, card_id, campaign_id, created_at):
    connection.execute(
        "INSERT INTO live_cards (id, campaign_id, button, input, reply, state, sources,"
        " created_at) VALUES (?, ?, 'npc', 'in town', '1. Mara', 'stopped', '{}', ?)",
        (card_id, campaign_id, created_at),
    )


def test_migration_10_groups_existing_cards_into_days_of_play(path):
    """Cards from version 9 keep every column and fall into days split by gaps
    over 6 hours: a session past midnight stays one day."""
    db.migrate(path, db.load_migrations()[:9])
    with raw(path) as connection:
        for campaign_id, name in ((1, "Zaonus"), (2, "Vellmark")):
            connection.execute(
                "INSERT INTO campaigns (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (campaign_id, name, NOW, NOW),
            )
        add_v9_card(connection, 10, 1, "2026-12-05T19:00:00.000Z")
        add_v9_card(connection, 11, 1, "2026-12-06T01:00:00.000Z")  # 6 h later: same day
        add_v9_card(connection, 12, 1, "2026-12-06T07:00:01.000Z")  # just over 6 h: new day
        add_v9_card(connection, 13, 2, "2026-12-06T01:30:00.000Z")  # another campaign's
        add_v9_card(connection, 20, 1, "2026-12-06T07:30:00.000Z")
        connection.execute("DELETE FROM live_cards WHERE id = 20")  # cleared before v10

    db.migrate(path, db.load_migrations()[:10])

    with raw(path) as connection:
        cards = connection.execute(
            "SELECT id, campaign_id, button, input, reply, state, sources, created_at, cleared_at"
            " FROM live_cards ORDER BY id"
        ).fetchall()
        assert [card[0] for card in cards] == [10, 11, 12, 13]
        assert cards[0][2:] == (
            "npc",
            "in town",
            "1. Mara",
            "stopped",
            "{}",
            "2026-12-05T19:00:00.000Z",
            None,
        )
        days = connection.execute(
            "SELECT campaign_id, title, started_at, updated_at,"
            " (SELECT group_concat(id) FROM live_cards c WHERE c.day_id = d.id)"
            " FROM live_days d ORDER BY campaign_id, started_at"
        ).fetchall()
        assert days == [
            (1, None, "2026-12-05T19:00:00.000Z", "2026-12-06T01:00:00.000Z", "10,11"),
            (1, None, "2026-12-06T07:00:01.000Z", "2026-12-06T07:00:01.000Z", "12"),
            (2, None, "2026-12-06T01:30:00.000Z", "2026-12-06T01:30:00.000Z", "13"),
        ]
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        # The deleted card's id isn't handed out again.
        connection.execute("PRAGMA foreign_keys = ON")
        new = connection.execute(
            "INSERT INTO live_cards (campaign_id, day_id, button, reply, state, created_at)"
            " VALUES (1, (SELECT min(id) FROM live_days), 'npc', 'x', 'done', ?)",
            (NOW,),
        ).lastrowid
        assert new == 21
        assert {
            row[0] for row in connection.execute("SELECT name FROM sqlite_temp_master")
        } == set()


def test_migration_10_with_no_cards(path):
    db.migrate(path, db.load_migrations()[:9])
    db.migrate(path, db.load_migrations()[:10])
    with raw(path) as connection:
        assert connection.execute("SELECT count(*) FROM live_days").fetchone()[0] == 0
