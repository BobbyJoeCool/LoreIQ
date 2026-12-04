"""The search index: chunks and keyword rows written with each entry, and the
background embedder, against the fixture vault and the fake Ollama."""

import json
import shutil
from pathlib import Path

import httpx2
import pytest
from sqlite_vec import serialize_float32

import fake_ollama
from fixtures import vault_expected
from loreiq_core import db, search_index
from loreiq_core.db import connect
from loreiq_core.search_index import PendingChunk, document_prefix

BORIN = "People/NPCs/Northreach/Borin Ironhand.md"


@pytest.fixture
def vellmark(tmp_path) -> Path:
    return Path(shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))


@pytest.fixture
def cid(client) -> int:
    return client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]


def settle(client) -> None:
    """Wait for the background embedder to finish what it was woken for."""
    assert client.app.state.indexer.settled.wait(30), "the indexer never settled"


def import_vault(client, campaign_id, path) -> None:
    response = client.put(f"/api/campaigns/{campaign_id}/vault", json={"path": str(path)})
    assert response.status_code == 200, response.text
    client.app.state.vault_jobs.wait(campaign_id, timeout=30)
    settle(client)


def rescan(client, campaign_id) -> None:
    assert client.post(f"/api/campaigns/{campaign_id}/vault/import").status_code == 202
    client.app.state.vault_jobs.wait(campaign_id, timeout=30)
    settle(client)


def search(client, campaign_id) -> dict:
    return client.get(f"/api/campaigns/{campaign_id}/vault").json()["search"]


def query(client, sql: str, params=()) -> list[tuple]:
    connection = connect(client.app.state.db_path)
    try:
        return [tuple(row) for row in connection.execute(sql, params)]
    finally:
        connection.close()


def entry_id(client, vault_file: str) -> int:
    [(found,)] = query(client, "SELECT id FROM lore_entries WHERE vault_file = ?", (vault_file,))
    return found


def chunks(client, entry: int) -> list[tuple[int, str, str]]:
    return query(
        client,
        "SELECT id, heading, text FROM lore_chunks WHERE entry_id = ? ORDER BY position",
        (entry,),
    )


def vector_ids(client) -> set[int]:
    return {chunk_id for (chunk_id,) in query(client, "SELECT chunk_id FROM lore_vectors")}


def keyword(client, words: str) -> list[str]:
    """Entry names whose chunks match, best first."""
    rows = query(
        client,
        "SELECT e.name FROM lore_chunks_fts f JOIN lore_chunks c ON c.id = f.rowid"
        " JOIN lore_entries e ON e.id = c.entry_id WHERE lore_chunks_fts MATCH ? ORDER BY rank",
        (words,),
    )
    return list(dict.fromkeys(name for (name,) in rows))


def create(client, campaign_id, **entry) -> dict:
    response = client.post(
        f"/api/campaigns/{campaign_id}/lore", json={"type": "npc", "name": "Mara", **entry}
    )
    assert response.status_code == 201, response.text
    return response.json()


class Switchable(httpx2.AsyncBaseTransport):
    """The fake Ollama, or no Ollama at all while `down` is set."""

    def __init__(self, down: bool) -> None:
        self.down = down
        self.inner = httpx2.ASGITransport(app=fake_ollama.app)
        self.embedded: list[str] = []

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        if self.down:
            raise httpx2.ConnectError("Connection refused", request=request)
        if request.url.path == "/api/embed":
            self.embedded.extend(json.loads(request.content)["input"])
        return await self.inner.handle_async_request(request)


# --- Importing a vault ----------------------------------------------------------------


def test_an_import_chunks_every_note_and_embeds_every_chunk(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    notes = query(client, "SELECT count(*) FROM lore_entries WHERE source = 'vault'")[0][0]
    with_chunks = query(client, "SELECT count(DISTINCT entry_id) FROM lore_chunks")[0][0]
    assert with_chunks == notes == len(vault_expected.NOTES)
    status = search(client, cid)
    assert status["chunks"] > notes
    assert status == {
        "chunks": status["chunks"],
        "embedded": status["chunks"],
        "state": "ready",
        "problem": None,
    }
    assert query(client, "SELECT model, dimensions FROM search_index") == [
        (fake_ollama.EMBED_MODEL, fake_ollama.EMBED_DIMENSIONS)
    ]


def test_a_note_is_chunked_by_section_with_its_fields_first(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    found = [
        (heading, text.split("\n")[0])
        for _, heading, text in chunks(client, entry_id(client, BORIN))
    ]

    assert found == [
        ("", "Race: Dwarf"),
        (
            "Who He Is",
            "Borin runs the forge by the east gate of Brinemoor. He shod half the horses"
            " in Northreach and owes the Guild three hundred gold for a debt he swears was his"
            " brother's.",
        ),
        (
            "What He Knows",
            "He forged the lock on the Lantern of Still Water's case, and he"
            " remembers the stranger who paid for it in old crowns: The Grey Surveyor.",
        ),
    ]


def test_keyword_search_finds_notes_by_text_and_name_in_any_case(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    assert keyword(client, "horses") == ["Borin Ironhand"]
    assert keyword(client, "name:ironhand") == ["Borin Ironhand"]
    assert keyword(client, "name:ÆLFRIC") == ["Ælfric Thane"]
    assert keyword(client, "noon") == ["Brinemoor"]  # "The Docks" section


def test_keyword_search_ignores_accents(client, cid):
    create(client, cid, name="Élodie", body="She sells maps in Brève.")

    assert keyword(client, "elodie") == ["Élodie"]
    assert keyword(client, "breve") == ["Élodie"]


def test_vectors_find_the_note_that_answers_a_question(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    question = fake_ollama.embedding("Who runs the forge by the east gate?")

    [(name,)] = query(
        client,
        "SELECT e.name FROM lore_vectors v JOIN lore_chunks c ON c.id = v.chunk_id"
        " JOIN lore_entries e ON e.id = c.entry_id"
        " WHERE v.embedding MATCH ? AND k = 1",
        (serialize_float32(question),),
    )

    assert name == "Borin Ironhand"


def test_a_rescan_of_an_unchanged_vault_keeps_every_chunk_and_vector(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    before = query(client, "SELECT id, hash FROM lore_chunks ORDER BY id")
    vectors = vector_ids(client)

    rescan(client, cid)

    assert query(client, "SELECT id, hash FROM lore_chunks ORDER BY id") == before
    assert vector_ids(client) == vectors


@pytest.fixture
def watched(make_client):
    transport = Switchable(down=False)
    return make_client(transport=transport), transport


def test_changing_one_section_re_embeds_only_its_chunk(watched, vellmark):
    client, transport = watched
    campaign = client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    import_vault(client, campaign, vellmark)
    borin = entry_id(client, BORIN)
    before = chunks(client, borin)
    transport.embedded.clear()

    note = vellmark / BORIN
    note.write_text(note.read_text().replace("three hundred gold", "four hundred gold"))
    rescan(client, campaign)

    after = chunks(client, borin)
    assert [row[0] for row in after][0::2] == [row[0] for row in before][0::2]  # fields, knows
    assert after[1][0] != before[1][0]  # "Who He Is" is a new chunk
    assert len(transport.embedded) == 1 and "four hundred gold" in transport.embedded[0]
    assert before[1][0] not in vector_ids(client)  # the old chunk's vector is gone
    assert search(client, campaign)["state"] == "ready"


def test_a_deleted_note_takes_its_chunks_keyword_rows_and_vectors(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    old = {chunk_id for chunk_id, _, _ in chunks(client, entry_id(client, BORIN))}

    (vellmark / BORIN).unlink()
    rescan(client, cid)

    assert not old & {row[0] for row in query(client, "SELECT id FROM lore_chunks")}
    assert not old & {row[0] for row in query(client, "SELECT rowid FROM lore_chunks_fts")}
    assert not old & vector_ids(client)
    assert "Borin Ironhand" not in keyword(client, "forge")


def test_clearing_the_vault_empties_its_part_of_the_index(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    client.delete(f"/api/campaigns/{cid}/vault")
    settle(client)

    assert query(client, "SELECT count(*) FROM lore_chunks") == [(0,)]
    assert query(client, "SELECT count(*) FROM lore_chunks_fts") == [(0,)]
    assert vector_ids(client) == set()
    assert search(client, cid) == {"chunks": 0, "embedded": 0, "state": "ready", "problem": None}


# --- Hand-written entries -------------------------------------------------------------


def test_a_new_entry_is_indexed_with_its_name_and_aliases(client, cid):
    entry = create(client, cid, aliases=["the Ferrywoman"], body="She runs the ferry.")
    settle(client)

    assert [(h, t) for _, h, t in chunks(client, entry["id"])] == [("", "She runs the ferry.")]
    assert keyword(client, "ferrywoman") == ["Mara"]
    assert keyword(client, "ferry") == ["Mara"]
    assert search(client, cid)["embedded"] == 1


def test_editing_an_entry_re_indexes_it(client, cid):
    entry = create(client, cid, body="She runs the ferry.", fields=[{"key": "Age", "value": "30"}])
    settle(client)
    [fields_chunk, body_chunk] = chunks(client, entry["id"])

    client.patch(f"/api/campaigns/{cid}/lore/{entry['id']}", json={"body": "She sank the ferry."})
    settle(client)

    after = chunks(client, entry["id"])
    assert after[0] == fields_chunk  # unchanged: same id, same vector
    assert after[1][0] != body_chunk[0] and after[1][2] == "She sank the ferry."
    assert vector_ids(client) == {fields_chunk[0], after[1][0]}
    assert keyword(client, "sank") == ["Mara"]
    assert keyword(client, "runs") == []


def test_renaming_an_entry_re_embeds_every_chunk(client, cid):
    entry = create(client, cid, body="She runs the ferry.")
    settle(client)
    [(old, _, _)] = chunks(client, entry["id"])

    client.patch(f"/api/campaigns/{cid}/lore/{entry['id']}", json={"name": "Mara Venn"})
    settle(client)

    [(new, _, _)] = chunks(client, entry["id"])
    assert new != old  # the name is in what the model reads
    assert vector_ids(client) == {new}


def test_changing_only_aliases_keeps_the_chunks_but_updates_keyword_rows(client, cid):
    entry = create(client, cid, body="She runs the ferry.", aliases=["Old Name"])
    settle(client)
    before = chunks(client, entry["id"])

    client.patch(f"/api/campaigns/{cid}/lore/{entry['id']}", json={"aliases": ["Ferrywoman"]})
    settle(client)

    assert chunks(client, entry["id"]) == before
    assert keyword(client, "ferrywoman") == ["Mara"]
    assert keyword(client, '"old name"') == []


def test_deleting_an_entry_removes_it_from_the_index(client, cid):
    entry = create(client, cid, body="She runs the ferry.")
    settle(client)

    client.delete(f"/api/campaigns/{cid}/lore/{entry['id']}")
    settle(client)

    assert query(client, "SELECT count(*) FROM lore_chunks") == [(0,)]
    assert keyword(client, "ferry") == []
    assert vector_ids(client) == set()


def test_deleting_a_campaign_removes_its_lore_from_the_index(client, cid):
    create(client, cid, body="She runs the ferry.")
    settle(client)

    client.delete(f"/api/campaigns/{cid}")
    settle(client)

    assert query(client, "SELECT count(*) FROM lore_chunks_fts") == [(0,)]
    assert vector_ids(client) == set()


def test_entries_written_before_the_index_existed_are_indexed_at_startup(make_client, settings):
    path = db.database_path(settings.data_dir)
    db.migrate(path)
    connection = connect(path)
    connection.execute(
        "INSERT INTO campaigns (name, created_at, updated_at) VALUES ('Old', 'x', 'x')"
    )
    connection.execute(
        "INSERT INTO lore_entries (campaign_id, type, name, body, created_at, updated_at)"
        " VALUES (1, 'npc', 'Borin', 'The smith.', 'x', 'x')"
    )
    connection.commit()
    connection.close()

    client = make_client()
    settle(client)

    assert [(h, t) for _, h, t in chunks(client, 1)] == [("", "The smith.")]
    assert len(vector_ids(client)) == 1


# --- When embedding can't happen ------------------------------------------------------


def test_a_missing_embedding_model_waits_and_says_how_to_install_it(make_client, vellmark):
    client = make_client(embed_model="nomic-embed-text")
    campaign = client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]

    import_vault(client, campaign, vellmark)

    status = search(client, campaign)
    assert status["chunks"] > 0 and status["embedded"] == 0
    assert status["state"] == "waiting"
    assert status["problem"] == (
        'The embedding model "nomic-embed-text" isn\'t installed.'
        " Install it with: ollama pull nomic-embed-text"
    )
    assert keyword(client, "horses") == ["Borin Ironhand"]  # keyword search still works


def test_with_ollama_down_it_waits_and_catches_up_on_the_next_save(make_client):
    transport = Switchable(down=True)
    client = make_client(transport=transport)
    campaign = client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    create(client, campaign, body="She runs the ferry.")
    settle(client)
    assert search(client, campaign) == {
        "chunks": 1,
        "embedded": 0,
        "state": "waiting",
        "problem": "Can't reach Ollama, so new notes can't be embedded yet.",
    }

    transport.down = False
    create(client, campaign, name="Tobble", body="He sells eels.")
    settle(client)

    assert search(client, campaign) == {
        "chunks": 2,
        "embedded": 2,
        "state": "ready",
        "problem": None,
    }


def test_documents_get_the_prefix_their_model_expects(make_client, monkeypatch):
    monkeypatch.setitem(search_index.DOCUMENT_PREFIXES, "fake-embed", "search_document: ")
    transport = Switchable(down=False)
    client = make_client(transport=transport)
    campaign = client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]

    create(client, campaign, body="She runs the ferry.")
    settle(client)

    assert transport.embedded == ["search_document: Mara (NPC)\n\nShe runs the ferry."]


@pytest.mark.parametrize(
    ("model", "prefix"),
    [
        ("nomic-embed-text", "search_document: "),
        ("nomic-embed-text:latest", "search_document: "),
        ("embeddinggemma:300m", "title: none | text: "),
        ("mxbai-embed-large", ""),
    ],
)
def test_document_prefixes_by_model(model, prefix):
    assert document_prefix(model) == prefix


# --- Changing the embedding model -----------------------------------------------------


@pytest.fixture
def indexed(tmp_path):
    """A database with one entry indexed, and a connection to it."""
    path = tmp_path / "loreiq.db"
    db.migrate(path)
    connection = connect(path)
    connection.execute(
        "INSERT INTO campaigns (name, created_at, updated_at) VALUES ('A', 'x', 'x')"
    )
    connection.execute(
        "INSERT INTO lore_entries (campaign_id, type, name, body, created_at, updated_at)"
        " VALUES (1, 'npc', 'Borin', '## One\nFirst.\n## Two\nSecond.', 'x', 'x')"
    )
    search_index.index_entry(connection, 1)
    connection.commit()
    yield connection
    connection.close()


def embed_all(connection, model: str, dimensions: int) -> None:
    pending = search_index.pending_chunks(connection, model, 100)
    search_index.store_vectors(connection, model, pending, [[1.0] * dimensions] * len(pending))
    connection.commit()


def test_another_model_makes_every_chunk_pending_again(indexed):
    embed_all(indexed, "model-a", 3)
    assert search_index.pending_chunks(indexed, "model-a", 100) == []

    pending = search_index.pending_chunks(indexed, "model-b", 100)

    assert [chunk.text for chunk in pending] == [
        "Borin (NPC) > One\n\nFirst.",
        "Borin (NPC) > Two\n\nSecond.",
    ]
    assert search_index.campaign_counts(indexed, 1, "model-b") == search_index.Counts(2, 0)


def test_the_new_models_vectors_replace_the_old_ones_with_its_dimension(indexed):
    embed_all(indexed, "model-a", 3)

    embed_all(indexed, "model-b", 5)

    assert search_index.vector_model(indexed) == ("model-b", 5)
    assert search_index.campaign_counts(indexed, 1, "model-b") == search_index.Counts(2, 2)
    assert search_index.campaign_counts(indexed, 1, "model-a") == search_index.Counts(2, 0)


def test_a_vector_for_a_chunk_deleted_meanwhile_is_not_stored(indexed):
    pending = search_index.pending_chunks(indexed, "model-a", 100)
    indexed.execute("DELETE FROM lore_chunks WHERE id = ?", (pending[0].id,))

    search_index.store_vectors(indexed, "model-a", pending, [[1.0, 0.0]] * len(pending))

    stored = {row[0] for row in indexed.execute("SELECT chunk_id FROM lore_vectors")}
    assert stored == {pending[1].id}


def test_a_chunk_embedded_twice_keeps_one_vector(indexed):
    [first, *_] = search_index.pending_chunks(indexed, "model-a", 100)
    chunk = PendingChunk(first.id, first.text)

    search_index.store_vectors(indexed, "model-a", [chunk], [[1.0, 0.0]])
    search_index.store_vectors(indexed, "model-a", [chunk], [[0.0, 1.0]])

    assert (
        indexed.execute(
            "SELECT count(*) FROM lore_vectors WHERE chunk_id = ?", (first.id,)
        ).fetchone()[0]
        == 1
    )
