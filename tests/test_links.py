"""The wikilink graph: resolving links like Obsidian, storing them on import, and
keeping them right as notes are added, renamed and deleted."""

import shutil
from pathlib import Path

import pytest

from fixtures import vault_expected
from loreiq_core.db import connect
from loreiq_core.links import NoteIndex, is_note_target

# --- Resolving -------------------------------------------------------------------------

NOTES = {
    "Locations/Brinemoor.md": 1,
    "History and Lore/Old Kingdom/Brinemoor.md": 2,
    "People/NPCs/Borin Ironhand.md": 3,
    "People/Ælfric Thane.md": 4,
    "Lore/St. Clair.md": 5,
}


@pytest.fixture
def index() -> NoteIndex:
    return NoteIndex(NOTES)


@pytest.mark.parametrize(
    ("target", "expected"),
    [
        ("Borin Ironhand", 3),
        ("borin ironhand", 3),  # any case
        ("Borin Ironhand.md", 3),
        ("People/NPCs/Borin Ironhand", 3),  # a full path
        ("NPCs/Borin Ironhand", 3),  # the end of a path
        ("Aélfric Thane".replace("Aé", "Æ"), 4),
        ("Æ".join(["", "lfric Thane"]).lower(), 4),  # "ælfric thane"
        ("St. Clair", 5),  # a dot in a name isn't a file type
        ("The Drowned Bell", None),  # no such note
        ("Other/Borin Ironhand", None),  # a path that doesn't match
        ("", None),
    ],
)
def test_links_resolve_by_name_or_path(index, target, expected):
    assert index.resolve(target) == expected


def test_a_shared_name_resolves_to_the_note_nearest_the_root(index):
    assert index.resolve("Brinemoor") == 1


def test_a_path_picks_between_notes_with_the_same_name(index):
    assert index.resolve("Old Kingdom/Brinemoor") == 2
    assert index.resolve("History and Lore/Old Kingdom/Brinemoor.md") == 2


def test_names_compare_in_one_unicode_form():
    index = NoteIndex({"People/Éowyn.md": 9})

    assert index.resolve("Éowyn") == 9


@pytest.mark.parametrize(
    ("target", "note"),
    [
        ("Brinemoor", True),
        ("Brinemoor.md", True),
        ("St. Clair", True),
        ("Mr.Smith", True),
        ("borin.png", False),
        ("Maps/Vellmark.JPG", False),
        ("Rules.pdf", False),
        ("Board.canvas", False),
    ],
)
def test_only_notes_are_link_targets(target, note):
    assert is_note_target(target) is note


# --- The graph after an import ----------------------------------------------------------


@pytest.fixture
def vellmark(tmp_path) -> Path:
    return Path(shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))


@pytest.fixture
def cid(client) -> int:
    return client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]


def vault_url(campaign_id) -> str:
    return f"/api/campaigns/{campaign_id}/vault"


def wait(client, campaign_id) -> dict:
    client.app.state.vault_jobs.wait(campaign_id, timeout=30)
    status = client.get(vault_url(campaign_id)).json()
    assert status["progress"]["state"] == "done", status["progress"]
    return status


def import_vault(client, campaign_id, folder) -> dict:
    client.put(vault_url(campaign_id), json={"path": str(folder)})
    return wait(client, campaign_id)


def rescan(client, campaign_id) -> dict:
    client.post(f"{vault_url(campaign_id)}/import")
    return wait(client, campaign_id)


def ids(client, campaign_id) -> dict[str, int]:
    entries = client.get(f"/api/campaigns/{campaign_id}/lore").json()
    return {e["vault_file"]: e["id"] for e in entries if e["vault_file"]}


def get(client, campaign_id, entry_id) -> dict:
    return client.get(f"/api/campaigns/{campaign_id}/lore/{entry_id}").json()


def entry_at(client, campaign_id, path) -> dict:
    return get(client, campaign_id, ids(client, campaign_id)[path])


BORIN = "People/NPCs/Northreach/Borin Ironhand.md"
BRINEMOOR = "Locations/Brinemoor.md"
OLD_TOBBLE = "People/NPCs/Southmarch/Old Tobble.md"
YSOLDE = "People/NPCs/Northreach/Ysolde Venn.md"


def test_an_entry_lists_each_note_it_links_to_once(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    found = ids(client, cid)

    borin = entry_at(client, cid, BORIN)

    assert borin["links"] == [
        {"target": "Brinemoor", "entry_id": found[BRINEMOOR]},
        {"target": "Northreach", "entry_id": found["Locations/Northreach/Northreach.md"]},
        {"target": "The Saltwick Guild", "entry_id": found["Organizations/The Saltwick Guild.md"]},
        {"target": "Lantern of Still Water", "entry_id": found[
            "Homebrew Magic Items/Lantern of Still Water.md"
        ]},
        {"target": "The Grey Surveyor", "entry_id": found["People/Bad Guys/The Grey Surveyor.md"]},
    ]  # fmt: skip


def test_images_are_not_links(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    targets = [link["target"] for link in entry_at(client, cid, BRINEMOOR)["links"]]

    assert "brinemoor-map.png" not in targets
    assert "borin.png" not in [link["target"] for link in entry_at(client, cid, BORIN)["links"]]


def test_a_link_to_a_missing_note_is_kept_unresolved(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    links = entry_at(client, cid, OLD_TOBBLE)["links"]

    (missing,) = vault_expected.MISSING_LINK_TARGETS
    assert {"target": missing, "entry_id": None} in links


def test_a_heading_link_resolves_to_its_note(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    links = entry_at(client, cid, "Locations/The Rusty Anchor.md")["links"]

    assert links == [{"target": "Brinemoor", "entry_id": ids(client, cid)[BRINEMOOR]}]


def test_a_shared_name_links_to_the_note_nearest_the_root(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    found = ids(client, cid)

    links = entry_at(client, cid, "Miscellany/Captain Wenna.md")["links"]

    assert links == [{"target": "Brinemoor", "entry_id": found[BRINEMOOR]}]


def test_backlinks_list_the_entries_that_link_here_by_name(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    backlinks = entry_at(client, cid, BORIN)["backlinks"]

    assert [link["name"] for link in backlinks] == [
        "Brinemoor",
        "Old Tobble",
        "Session 01 - Arrival at Brinemoor",
        "The Saltwick Guild",
        "Ysolde Venn",
    ]
    assert {link["type"] for link in backlinks} == {"location", "npc", "recap", "faction"}


def test_shown_text_used_twice_becomes_a_link_alias(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    for name, aliases in vault_expected.LINK_ALIASES.items():
        entry = entry_at(client, cid, BORIN)
        assert entry["name"] == name
        assert set(entry["link_aliases"]) == aliases
    # Shown once ("the Guild", "the docks"): not an alias.
    assert entry_at(client, cid, "Organizations/The Saltwick Guild.md")["link_aliases"] == []
    assert entry_at(client, cid, BRINEMOOR)["link_aliases"] == []


def test_lore_search_finds_an_entry_by_its_link_alias(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    found = client.get(f"/api/campaigns/{cid}/lore", params={"q": "THE SMITH"}).json()

    # "The Smith's Daughter" matches by name; Borin only by his link alias. Entries
    # that only mention "the smith" in their text come after.
    by_name = [e["name"] for e in found if e["text_match"] is None]
    assert by_name == ["Borin Ironhand", "The Smith's Daughter"]
    assert [e["name"] for e in found][:2] == by_name


def test_hand_written_entries_have_no_links(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    manual = client.post(
        f"/api/campaigns/{cid}/lore",
        json={"type": "npc", "name": "Mara", "body": "Knows [[Borin Ironhand|the smith]]."},
    ).json()

    assert (manual["links"], manual["backlinks"], manual["link_aliases"]) == ([], [], [])
    names = [link["name"] for link in entry_at(client, cid, BORIN)["backlinks"]]
    assert "Mara" not in names


# --- Keeping the graph right ------------------------------------------------------------


def test_a_note_written_later_picks_up_the_links_to_it(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    (vellmark / "Locations" / "The Drowned Bell.md").write_text("A sunken bell.\n")

    rescan(client, cid)

    bell = ids(client, cid)["Locations/The Drowned Bell.md"]
    assert {"target": "The Drowned Bell", "entry_id": bell} in entry_at(client, cid, OLD_TOBBLE)[
        "links"
    ]
    assert [link["name"] for link in get(client, cid, bell)["backlinks"]] == ["Old Tobble"]


def test_deleting_a_note_leaves_the_links_to_it_unresolved(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    (vellmark / "Organizations" / "The Saltwick Guild.md").unlink()

    rescan(client, cid)

    links = entry_at(client, cid, BORIN)["links"]
    assert {"target": "The Saltwick Guild", "entry_id": None} in links


def test_deleting_a_note_removes_the_links_in_it(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    (vellmark / YSOLDE).unlink()

    rescan(client, cid)

    borin = entry_at(client, cid, BORIN)
    assert "Ysolde Venn" not in [link["name"] for link in borin["backlinks"]]
    assert borin["link_aliases"] == []  # "the smith" is now shown only once


def test_renaming_a_note_moves_the_links_to_it(client, cid, vellmark):
    """Obsidian rewrites the links when a note is renamed, so both files change."""
    import_vault(client, cid, vellmark)
    northreach = vellmark / "Locations" / "Northreach" / "Northreach.md"
    northreach.rename(northreach.with_name("The North Reach.md"))
    borin = vellmark / BORIN
    borin.write_text(borin.read_text().replace("[[Northreach]]", "[[The North Reach]]"))

    rescan(client, cid)

    renamed = ids(client, cid)["Locations/Northreach/The North Reach.md"]
    links = entry_at(client, cid, BORIN)["links"]
    assert {"target": "The North Reach", "entry_id": renamed} in links
    # Notes not yet rewritten keep the old name, unresolved.
    vellmark_links = entry_at(client, cid, "Locations/Vellmark.md")["links"]
    assert {"target": "Northreach", "entry_id": None} in vellmark_links
    assert "Borin Ironhand" in [link["name"] for link in get(client, cid, renamed)["backlinks"]]


def test_renaming_a_shared_name_points_links_at_the_other_note(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    (vellmark / BRINEMOOR).rename(vellmark / "Locations" / "Brinemoor Harbor.md")

    rescan(client, cid)

    other = ids(client, cid)["History and Lore/Old Kingdom/Brinemoor.md"]
    links = entry_at(client, cid, "Miscellany/Captain Wenna.md")["links"]
    assert links == [{"target": "Brinemoor", "entry_id": other}]


def test_a_changed_note_replaces_its_links(client, cid, vellmark):
    import_vault(client, cid, vellmark)
    (vellmark / "Unsorted" / "Fogwatch Tower.md").write_text(
        "Near [[Southmarch]] and [[Nowhere]].\n"
    )

    rescan(client, cid)

    links = entry_at(client, cid, "Unsorted/Fogwatch Tower.md")["links"]
    assert links == [
        {"target": "Southmarch", "entry_id": ids(client, cid)["Locations/Southmarch.md"]},
        {"target": "Nowhere", "entry_id": None},
    ]


def test_a_link_within_the_note_points_at_itself(client, cid, vellmark):
    (vellmark / "Locations" / "Self.md").write_text("# Top\nSee [[#Top]].\n")
    import_vault(client, cid, vellmark)

    entry = entry_at(client, cid, "Locations/Self.md")

    assert entry["links"] == []  # heading-only links aren't listed for the body
    assert entry["backlinks"] == []  # nor as a backlink to itself
    connection = connect(client.app.state.db_path)
    try:
        rows = connection.execute(
            "SELECT target, heading, to_entry FROM lore_links WHERE from_entry = ?", (entry["id"],)
        ).fetchall()
    finally:
        connection.close()
    assert [tuple(row) for row in rows] == [("", "Top", entry["id"])]


def test_disconnecting_the_vault_removes_its_links(client, cid, vellmark):
    import_vault(client, cid, vellmark)

    client.delete(vault_url(cid))

    connection = connect(client.app.state.db_path)
    try:
        assert connection.execute("SELECT count(*) FROM lore_links").fetchone()[0] == 0
    finally:
        connection.close()


def test_each_spelling_of_a_target_is_listed_for_the_body(client, cid, vellmark):
    """The UI matches the body's links exactly, so every spelling must be listed;
    folding them together here (Python) and there (JavaScript) disagrees on "ß"."""
    (vellmark / "Locations" / "Straße.md").write_text("A road.\n")
    (vellmark / "Locations" / "Roads.md").write_text(
        "Take [[Straße]], [[STRASSE]] or [[Straße]].\n"
    )
    import_vault(client, cid, vellmark)
    road = ids(client, cid)["Locations/Straße.md"]

    links = entry_at(client, cid, "Locations/Roads.md")["links"]

    assert links == [
        {"target": "Straße", "entry_id": road},
        {"target": "STRASSE", "entry_id": road},
    ]
