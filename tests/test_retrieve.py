"""The lore retriever, against the fixture vault and the fake embeddings. Most
tests are questions a DM might ask, with the entries that should come back."""

import shutil
import unicodedata
from pathlib import Path

import pytest

import fake_ollama
from fixtures import vault_expected
from loreiq_core import retrieve as retriever
from loreiq_core import search_index
from loreiq_core.db import connect
from loreiq_core.models import Message, ModelNotFound, ModelUnavailable
from loreiq_core.retrieve import Reason, find_lore, query_text, retrieve


@pytest.fixture
def cid(client) -> int:
    return client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]


@pytest.fixture
def vellmark(client, cid, tmp_path) -> int:
    """The fixture vault imported and embedded; the campaign's id."""
    vault = shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark")
    import_into(client, cid, vault)
    return cid


def import_into(client, campaign_id: int, vault: Path) -> None:
    response = client.put(f"/api/campaigns/{campaign_id}/vault", json={"path": str(vault)})
    assert response.status_code == 200, response.text
    client.app.state.vault_jobs.wait(campaign_id, timeout=30)
    assert client.app.state.indexer.settled.wait(30)


@pytest.fixture
def db(client):
    connection = connect(client.app.state.db_path)
    yield connection
    connection.close()


def ask(db, campaign_id, question, **options):
    """retrieve() with the question embedded the way the index's model would."""
    return retrieve(db, campaign_id, question, fake_ollama.embedding(question), **options)


def names(found) -> list[str]:
    return [entry.name for entry in found.entries]


def entry(found, name):
    [match] = [e for e in found.entries if e.name == name]
    return match


def create(client, campaign_id, **body) -> dict:
    response = client.post(f"/api/campaigns/{campaign_id}/lore", json={"body": "", **body})
    assert response.status_code == 201, response.text
    assert client.app.state.indexer.settled.wait(30)
    return response.json()


# --- Questions ---------------------------------------------------------------------


def test_a_question_finds_the_entry_that_answers_it_first(db, vellmark):
    assert names(ask(db, vellmark, "Who hates every page of her ledger?"))[0] == "Ysolde Venn"


@pytest.mark.parametrize(
    ("question", "answer"),
    [
        # Brinemoor's East Gate section also answers this ("The forge stands here").
        ("Who runs the forge by the east gate?", "Borin Ironhand"),
        ("Who controls trade in the port?", "The Saltwick Guild"),
        ("Who guides ships through the shoals?", "Ysolde Venn"),
    ],
)
def test_a_question_finds_the_entry_that_answers_it_near_the_top(db, vellmark, question, answer):
    assert answer in names(ask(db, vellmark, question))[:3]


def test_an_entry_found_by_both_searches_says_so(db, vellmark):
    borin = entry(ask(db, vellmark, "Who runs the forge by the east gate?"), "Borin Ironhand")

    assert Reason("keyword") in borin.reasons
    assert Reason("meaning") in borin.reasons


def test_vector_search_finds_what_no_keyword_matches(db, vellmark):
    # A vector made from Ysolde's text, for a question that shares no word with it.
    [(text,)] = db.execute(
        "SELECT c.text FROM lore_chunks c JOIN lore_entries e ON e.id = c.entry_id"
        " WHERE e.name = 'Ysolde Venn' AND c.heading = 'Who She Is'"
    ).fetchall()

    found = retrieve(db, vellmark, "zzyzx", fake_ollama.embedding(text))

    assert names(found)[0] == "Ysolde Venn"
    assert entry(found, "Ysolde Venn").reasons == [Reason("meaning")]


def test_without_a_vector_it_searches_by_keyword_alone(db, vellmark):
    found = retrieve(db, vellmark, "Who runs the forge by the east gate?", None)

    assert "Borin Ironhand" in names(found)[:3]
    assert all(Reason("meaning") not in e.reasons for e in found.entries)


def test_common_words_alone_find_nothing_by_keyword(db, vellmark):
    assert retrieve(db, vellmark, "who is the that was there", None).entries == []


# --- Named entries -----------------------------------------------------------------


def test_an_entry_named_in_the_question_comes_first_with_its_opening(db, vellmark):
    found = ask(db, vellmark, "Does the harbor pilot trust Borin Ironhand?")

    borin = found.entries[0]
    assert borin.name == "Borin Ironhand"
    assert borin.reasons[0] == Reason("named")
    headings = [chunk.heading for chunk in borin.chunks]
    assert headings[:2] == ["", "Who He Is"]  # its fields, then its first section


def test_a_named_entrys_links_rank_by_what_the_searches_found(db, vellmark, monkeypatch):
    """A named hub (a town) links to dozens of entries: being named mustn't lift them
    all above the searches' own hits."""
    monkeypatch.setattr(retriever, "SEARCH_DEPTH", 0)  # no search hits at all

    found = retrieve(db, vellmark, "Borin Ironhand", None)

    assert found.entries[0].name == "Borin Ironhand"
    assert entry(found, "Lantern of Still Water").score == 0


def test_named_entries_come_in_the_order_the_question_names_them(db, vellmark):
    found = ask(db, vellmark, "Has Ysolde Venn met Borin Ironhand?")

    assert names(found)[:2] == ["Ysolde Venn", "Borin Ironhand"]


@pytest.mark.parametrize(
    ("question", "named"),
    [
        ("What does the smith owe the guild?", "Borin Ironhand"),  # a link alias
        ("What is Kes carrying?", "Kestrel Ashdown"),  # a frontmatter alias, 3 letters
        ("Is ælfric thane still alive?", "Ælfric Thane"),  # non-ASCII, any case
        ("What does BORIN IRONHAND want?", "Borin Ironhand"),
    ],
)
def test_names_and_aliases_count_in_any_case(db, vellmark, question, named):
    assert Reason("named") in entry(ask(db, vellmark, question), named).reasons


def test_accents_dont_matter_in_names(client, db, cid):
    create(client, cid, type="npc", name="Éowyn Marsh", body="A ferrywoman.")

    found = ask(db, cid, "Where does eowyn marsh live?")

    assert found.entries[0].reasons[0] == Reason("named")


def test_a_name_counts_only_as_whole_words(db, vellmark):
    found = ask(db, vellmark, "Is there a Borin Ironhandson in town?")

    assert all(Reason("named") not in e.reasons for e in found.entries)


def test_a_name_or_alias_under_three_letters_never_counts(client, db, cid):
    create(client, cid, type="npc", name="Bo", aliases=["Al"], body="A stablehand.")

    found = ask(db, cid, "Did bo or al see anything?")

    assert all(Reason("named") not in e.reasons for e in found.entries)


# --- One link hop --------------------------------------------------------------------


def test_entries_linked_from_a_top_hit_come_along_with_their_opening(db, vellmark):
    found = ask(db, vellmark, "Tell me about Borin Ironhand")

    lantern = entry(found, "Lantern of Still Water")
    assert Reason("linked", "Borin Ironhand") in lantern.reasons
    assert lantern.score == pytest.approx(retriever.HOP_WEIGHT * found.entries[0].score)
    assert len(lantern.chunks) <= 2  # its opening only


def test_an_entry_found_directly_isnt_also_marked_linked(db, vellmark):
    found = ask(db, vellmark, "Who runs the forge by the east gate of Brinemoor?")

    borin = entry(found, "Borin Ironhand")
    assert all(reason.kind != "linked" for reason in borin.reasons)


def test_links_are_followed_one_hop_only(client, db, cid, tmp_path):
    vault = tmp_path / "Chain"
    vault.mkdir()
    (vault / "Alpha Prime.md").write_text("Knows [[Beta Second]].")
    (vault / "Beta Second.md").write_text("Knows [[Gamma Third]].")
    (vault / "Gamma Third.md").write_text("Knows nobody.")
    import_into(client, cid, vault)

    found = retrieve(db, cid, "Alpha Prime", None)

    assert names(found) == ["Alpha Prime", "Beta Second"]
    assert entry(found, "Beta Second").reasons == [Reason("linked", "Alpha Prime")]


# --- DM-only lore ----------------------------------------------------------------------


def test_dm_only_lore_is_included_by_default(db, vellmark):
    found = ask(db, vellmark, "Who paid Borin Ironhand in old crowns?")

    assert entry(found, "The Grey Surveyor").dm_only is True


def test_dm_only_lore_can_be_left_out_even_when_linked_or_named(db, vellmark):
    found = ask(
        db, vellmark, "What does The Grey Surveyor want from Borin Ironhand?", include_dm_only=False
    )

    dm_only = {
        name
        for path, (_, secret) in vault_expected.NOTES.items()
        if secret
        for name in [Path(path).stem]
    }
    assert "Borin Ironhand" in names(found)
    assert not dm_only & set(names(found))
    assert all(not e.dm_only for e in found.entries)


def test_left_out_dm_only_lore_cant_crowd_public_lore_out_of_the_searches(client, db, cid):
    for n in range(retriever.SEARCH_DEPTH + 1):
        create(
            client, cid, type="lore", name=f"Wyrm Lair {n}", body="Dragon, dragon.", dm_only=True
        )
    create(
        client,
        cid,
        type="lore",
        name="Harbor Notes",
        body="Ships, tides, nets and gulls; " * 20 + "once, a dragon.",
    )

    found = retrieve(db, cid, "dragon", fake_ollama.embedding("dragon"), include_dm_only=False)

    assert names(found) == ["Harbor Notes"]


# --- The budget ----------------------------------------------------------------------


def test_the_lore_kept_fits_the_budget(db, vellmark):
    for budget in (50, 300, 3_000):
        found = ask(db, vellmark, "Who runs the forge by the east gate?", budget=budget)

        used = sum(
            retriever.entry_heading_tokens(e.name, e.type)
            + sum(retriever.chunk_tokens(c.heading, c.text) for c in e.chunks)
            for e in found.entries
        )
        assert 0 < used <= budget


def test_a_named_entry_is_kept_before_better_scored_ones(db, vellmark):
    question = "Who runs the forge by the east gate? Ask Ysolde Venn."
    [(cost,)] = db.execute(
        "SELECT sum((length(c.heading) + length(c.text) + 3) / 4) FROM lore_chunks c"
        " JOIN lore_entries e ON e.id = c.entry_id WHERE e.name = 'Ysolde Venn'"
    ).fetchall()

    found = ask(db, vellmark, question, budget=cost)

    assert names(found)[0] == "Ysolde Venn"


def test_a_named_entrys_other_chunks_are_kept_best_first(client, db, cid):
    strong = "The lighthouse keeper tends the beacon every night. " * 6
    made = create(
        client,
        cid,
        type="npc",
        name="Quill Marsh",
        body=f"Opening words.\n\n## Weak\n\nAn aside.\n\n## Strong\n\n{strong}",
    )
    rows = db.execute(
        "SELECT heading, text FROM lore_chunks WHERE entry_id = ? ORDER BY position",
        (made["id"],),
    ).fetchall()
    room = retriever.entry_heading_tokens("Quill Marsh", "npc") + sum(
        retriever.chunk_tokens(row["heading"], row["text"]) for row in (rows[0], rows[2])
    )
    # Keyword search ranks the short "Weak" chunk first (the name is in every
    # chunk); the vector finds "Strong", which so scores higher overall.
    vector = fake_ollama.embedding(strong)

    found = retrieve(db, cid, "Quill Marsh", vector, budget=room)

    assert [chunk.heading for chunk in entry(found, "Quill Marsh").chunks] == ["", "Strong"]


def test_chunks_are_grouped_by_entry_in_the_entrys_order(db, vellmark):
    for found_entry in ask(db, vellmark, "Brinemoor docks east gate forge fog").entries:
        positions = [chunk.position for chunk in found_entry.chunks]
        assert positions == sorted(positions)


# --- Edges ---------------------------------------------------------------------------


def test_an_empty_index_finds_nothing(db, cid):
    found = ask(db, cid, "Who runs the forge?")

    assert found.entries == []


def test_a_blank_question_finds_nothing(db, vellmark):
    assert retrieve(db, vellmark, "  ?! ", None).entries == []


def test_another_campaigns_lore_is_never_found(client, db, vellmark):
    other = client.post("/api/campaigns", json={"name": "Other"}).json()["id"]
    theirs = create(client, other, type="npc", name="Borin Ironhand", body="Runs the east forge.")

    found = ask(db, vellmark, "Who runs the forge by the east gate? Borin Ironhand")

    assert found.entries
    assert theirs["id"] not in {e.id for e in found.entries}


# --- The query -----------------------------------------------------------------------


def chat(*contents: str) -> list[Message]:
    roles = ["user", "assistant"]
    return [Message(roles[i % 2], text) for i, text in enumerate(contents)]


def test_a_long_message_is_searched_alone():
    eight_words = "Who forged the lock on the lantern case?"

    assert query_text(chat("Tell me about Borin.", "He is a smith.", eight_words)) == eight_words


def test_a_short_message_brings_the_exchange_before_it():
    seven_words = "And what about his brother, the debtor?"

    query = query_text(
        chat("Old question.", "Old reply.", "Tell me about Borin.", "A smith.", seven_words)
    )

    assert query == "Tell me about Borin.\n\nA smith.\n\n" + seven_words


def test_a_short_first_message_is_searched_alone():
    assert query_text(chat("Borin?")) == "Borin?"


def test_no_messages_is_an_empty_query():
    assert query_text([]) == ""


# --- With the embedding model ----------------------------------------------------------


class Embedder:
    """Embeds like the fake Ollama, or fails as told; remembers what it was sent."""

    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.sent: list[str] = []

    async def embed(self, model, texts):
        self.sent.extend(texts)
        if self.error:
            raise self.error
        return [fake_ollama.embedding(text) for text in texts]


@pytest.mark.anyio
async def test_find_lore_embeds_the_query_with_its_models_prefix(db, vellmark, monkeypatch):
    monkeypatch.setitem(search_index.QUERY_PREFIXES, "fake-embed", "q: ")
    embedder = Embedder()

    found = await find_lore(
        db,
        vellmark,
        chat("Who runs the forge by the east gate?"),
        embedder,
        fake_ollama.EMBED_MODEL,
    )

    assert embedder.sent == ["q: Who runs the forge by the east gate?"]
    assert found.vector_problem is None
    assert Reason("meaning") in found.entries[0].reasons


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("error", "problem"),
    [
        (ModelUnavailable("down"), "Can't reach Ollama."),
        (ModelNotFound("fake-embed"), 'The embedding model "fake-embed" isn\'t installed.'),
    ],
)
async def test_find_lore_without_ollama_still_finds_by_keyword(db, vellmark, error, problem):
    found = await find_lore(
        db,
        vellmark,
        chat("Who runs the forge by the east gate?"),
        Embedder(error),
        fake_ollama.EMBED_MODEL,
    )

    assert found.vector_problem == problem
    assert "Borin Ironhand" in names(found)[:3]


@pytest.mark.anyio
async def test_find_lore_skips_vectors_built_by_another_model(db, vellmark):
    embedder = Embedder()

    found = await find_lore(db, vellmark, chat("Who runs the forge?"), embedder, "other-embed")

    assert embedder.sent == []
    assert found.vector_problem == 'No lore has been embedded with "other-embed" yet.'
    assert found.entries[0].name == "Borin Ironhand"


@pytest.mark.anyio
async def test_find_lore_with_nothing_to_search_asks_nothing(db, vellmark):
    embedder = Embedder()

    found = await find_lore(db, vellmark, chat("?"), embedder, fake_ollama.EMBED_MODEL)

    assert (found.entries, found.vector_problem, embedder.sent) == ([], None, [])


@pytest.mark.anyio
async def test_find_lore_in_a_campaign_with_no_lore_asks_nothing(db, cid):
    embedder = Embedder()

    found = await find_lore(db, cid, chat("Who runs the forge?"), embedder, "other-embed")

    assert (found.entries, found.vector_problem, embedder.sent) == ([], None, [])


# --- The note open in Obsidian (focus_file) ---------------------------------------------


def vault_file(db, name: str) -> str:
    [(path,)] = db.execute("SELECT vault_file FROM lore_entries WHERE name = ?", (name,)).fetchall()
    return path


def test_the_open_note_comes_first_with_its_opening(db, vellmark):
    open_note = vault_file(db, "Borin Ironhand")

    found = ask(db, vellmark, "Who guides ships through the shoals?", focus_file=open_note)

    borin = found.entries[0]
    assert borin.name == "Borin Ironhand"
    assert borin.reasons[0] == Reason("open")
    assert [chunk.heading for chunk in borin.chunks][:2] == ["", "Who He Is"]
    # The question's own answer is still found, after the open note.
    assert "Ysolde Venn" in names(found)[1:]


def test_the_open_note_comes_before_entries_the_question_names(db, vellmark):
    open_note = vault_file(db, "Ysolde Venn")

    found = ask(db, vellmark, "Does Borin Ironhand trust anyone?", focus_file=open_note)

    assert names(found)[:2] == ["Ysolde Venn", "Borin Ironhand"]


def test_an_open_note_the_question_also_names_stays_first_with_both_reasons(db, vellmark):
    open_note = vault_file(db, "Borin Ironhand")

    found = ask(db, vellmark, "Ysolde Venn and Borin Ironhand", focus_file=open_note)

    assert names(found)[0] == "Borin Ironhand"
    assert found.entries[0].reasons[:2] == [Reason("open"), Reason("named")]


def test_an_unknown_open_note_changes_nothing(db, vellmark):
    question = "Who guides ships through the shoals?"

    without = ask(db, vellmark, question)
    unknown = ask(db, vellmark, question, focus_file="Nowhere/Not a note.md")

    assert names(unknown) == names(without)
    assert all(Reason("open") not in e.reasons for e in unknown.entries)


def test_another_campaigns_note_is_never_the_open_note(client, db, vellmark, tmp_path):
    other = client.post("/api/campaigns", json={"name": "Other"}).json()["id"]
    open_note = vault_file(db, "Borin Ironhand")

    found = ask(db, other, "Borin", focus_file=open_note)

    assert found.entries == []


def test_a_dm_only_open_note_stays_out_when_dm_only_lore_is_left_out(db, vellmark):
    open_note = vault_file(db, "The Grey Surveyor")

    shown = ask(db, vellmark, "Who watches the harbor?", focus_file=open_note)
    hidden = ask(
        db, vellmark, "Who watches the harbor?", focus_file=open_note, include_dm_only=False
    )

    assert names(shown)[0] == "The Grey Surveyor"
    assert "The Grey Surveyor" not in names(hidden)


def test_the_open_note_still_fits_the_budget(db, vellmark):
    open_note = "Locations/Brinemoor.md"

    for budget in (50, 300):
        found = ask(db, vellmark, "Who runs the forge?", focus_file=open_note, budget=budget)
        used = sum(
            retriever.entry_heading_tokens(e.name, e.type)
            + sum(retriever.chunk_tokens(c.heading, c.text) for c in e.chunks)
            for e in found.entries
        )
        assert used <= budget


def test_each_entry_carries_its_notes_vault_path(client, db, vellmark):
    create(client, vellmark, type="npc", name="Hand-Written Harl", body="Harl sells eels.")

    found = ask(db, vellmark, "Borin Ironhand sells eels like Hand-Written Harl")

    assert entry(found, "Borin Ironhand").vault_file == vault_file(db, "Borin Ironhand")
    assert entry(found, "Borin Ironhand").vault_file.endswith(".md")
    assert entry(found, "Hand-Written Harl").vault_file is None


def test_an_open_note_sent_with_decomposed_accents_is_found(client, db, cid, tmp_path):
    """macOS may spell an accented name decomposed (NFD); vault paths are stored in NFC."""
    vault = tmp_path / "Accents"
    (vault / "Locations").mkdir(parents=True)
    (vault / "Locations" / "Café Noir.md").write_text("A smoky café by the docks.\n")
    (vault / "Locations" / "Harbor.md").write_text("Ships, ropes and gulls.\n")
    import_into(client, cid, vault)
    decomposed = unicodedata.normalize("NFD", "Locations/Café Noir.md")
    assert decomposed != "Locations/Café Noir.md"

    found = ask(db, cid, "Where do the ships dock?", focus_file=decomposed)

    assert names(found)[0] == "Café Noir"
    assert found.entries[0].reasons[0] == Reason("open")
