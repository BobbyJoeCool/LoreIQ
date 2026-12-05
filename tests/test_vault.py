"""The vault reader: which files are notes, and what each note says."""

import hashlib
import os
import shutil
import unicodedata
from dataclasses import replace
from datetime import UTC, datetime

import pytest

from fixtures.vault_expected import NOTES, SKIPPED, VAULT
from loreiq_core import vault
from loreiq_core.vault import Link, Section, Skipped

RULES = vault.default_rules()
WHEN = datetime(2026, 12, 4, tzinfo=UTC)


def parse(content: str, path: str = "Note.md"):
    return vault.parse_note(path, content, modified_at=WHEN, content_hash="h", rules=RULES)


@pytest.fixture(scope="module")
def fixture_notes() -> dict[str, vault.VaultNote]:
    _, notes = vault.read_vault(VAULT)
    return {note.path: note for note in notes}


@pytest.fixture
def copy(tmp_path):
    """A writable copy of the fixture vault."""
    target = tmp_path / "vault"
    shutil.copytree(VAULT, target)
    return target


# --- Scanning: which files are notes ---------------------------------------------------


def test_scan_finds_exactly_the_notes_in_the_answer_key():
    assert vault.scan(VAULT).notes == sorted(NOTES)


def test_skipped_folders_are_reported_once_and_other_files_by_name():
    skipped = {item.path: item.reason for item in vault.scan(VAULT).skipped}

    assert skipped == {
        ".obsidian/": "hidden folder",
        ".trash/": "hidden folder",
        "Images/": "skipped folder",
        "Maps/": "skipped folder",
        "Random Unused Stuff/": "skipped folder",
        "Region Indexes/": "skipped folder",
        "Templates/": "skipped folder",
        "Archive.zip": "not a Markdown note",
    }
    # Everything the answer key skips is covered, by the file or its folder.
    covered = [path for path in SKIPPED if path.endswith(".icloud")]
    for path in set(SKIPPED) - set(covered):
        assert any(path == item or path.startswith(item) for item in skipped if item), path


def test_skipped_folders_are_never_entered(copy):
    locked = copy / "Templates"
    locked.chmod(0)
    try:
        found = vault.scan(copy)
    finally:
        locked.chmod(0o755)

    assert Skipped("Templates/", "skipped folder") in found.skipped


def test_icloud_placeholders_are_listed_as_waiting_by_the_notes_own_name():
    assert vault.scan(VAULT).waiting == ["People/NPCs/Northreach/Hollis Crane.md"]


def test_skip_folders_only_apply_at_the_top_and_ignore_case(copy):
    (copy / "People" / "Templates").mkdir()
    (copy / "People" / "Templates" / "Kept.md").write_text("Not a template folder.")
    (copy / "templates").mkdir(exist_ok=True)  # same folder on a case-insensitive disk

    found = vault.scan(copy)

    assert "People/Templates/Kept.md" in found.notes
    assert not any(path.lower().startswith("templates/") for path in found.notes)


def test_notes_over_the_size_limit_are_skipped(copy):
    (copy / "Huge.md").write_text("x" * (RULES.max_note_bytes + 1))
    (copy / "Just right.md").write_text("x" * RULES.max_note_bytes)

    found = vault.scan(copy)

    assert Skipped("Huge.md", "larger than 1 MB") in found.skipped
    assert "Just right.md" in found.notes


def test_a_campaign_can_exclude_more(copy):
    rules = replace(RULES, extra_excludes=("Stories", "Miscellany/Tavern*"))

    found = vault.scan(copy, rules)

    assert Skipped("Stories/", "excluded for this campaign") in found.skipped
    assert Skipped("Miscellany/Tavern Names.md", "excluded for this campaign") in found.skipped
    assert "Miscellany/Captain Wenna.md" in found.notes


def test_hidden_files_are_skipped(copy):
    (copy / ".DS_Store.md").write_text("hidden")

    assert Skipped(".DS_Store.md", "hidden file") in vault.scan(copy).skipped


def test_decomposed_file_names_are_read_under_one_form(copy):
    decomposed = unicodedata.normalize("NFD", "Café Noir.md")
    (copy / decomposed).write_text("A café.")

    found = vault.scan(copy)
    note = vault.read_note(copy, "Café Noir.md")

    assert "Café Noir.md" in found.notes
    assert note.title == "Café Noir"
    assert note.text == "A café."


def test_an_empty_vault_has_no_notes(tmp_path):
    assert vault.scan(tmp_path) == vault.VaultScan([], [], [])


# --- Reading the fixture notes ---------------------------------------------------------


def test_every_note_reads_without_warnings(fixture_notes):
    assert set(fixture_notes) == set(NOTES)
    assert {path: note.warnings for path, note in fixture_notes.items() if note.warnings} == {}


def test_an_infobox_npc(fixture_notes):
    borin = fixture_notes["People/NPCs/Northreach/Borin Ironhand.md"]

    assert borin.title == "Borin Ironhand"
    assert borin.tags == ["NPC"]
    assert borin.fields == [
        ("Race", "Dwarf"),
        ("Gender", "Male"),
        ("Occupation", "Blacksmith"),
        ("Alignment", "Lawful Neutral"),
        ("Age", "142"),
        ("Voice", "Gravelly and slow; never finishes a joke"),
        ("Demeanor", "Gruff, fair, quietly proud"),
    ]  # the empty Hair Color is left out
    assert [s.headings for s in borin.sections] == [("Who He Is",), ("What He Knows",)]
    assert "the east gate of Brinemoor" in borin.text
    assert "owes the Guild three hundred gold" in borin.text  # shown text replaces the link
    for markup in ("[!infobox", "**Race:**", "borin.png", "[[", "Details"):
        assert markup not in borin.text


def test_the_body_is_kept_as_written_without_the_frontmatter(fixture_notes):
    borin = fixture_notes["People/NPCs/Northreach/Borin Ironhand.md"]
    raw = (VAULT / borin.path).read_text(encoding="utf-8")

    assert borin.body.startswith("\n> [!infobox|right wikipedia]+")
    assert raw.endswith(borin.body)
    assert "tags:" not in borin.body


def test_list_tags_and_links_with_headings_and_shown_text(fixture_notes):
    ysolde = fixture_notes["People/NPCs/Northreach/Ysolde Venn.md"]

    assert ysolde.tags == ["NPC", "harbor"]
    assert Link("Brinemoor", "The Docks", "the docks", embed=False) in ysolde.links
    assert Link("Borin Ironhand", "", "the smith", embed=False) in ysolde.links
    assert "through the shoals off the docks" in ysolde.text


def test_frontmatter_aliases(fixture_notes):
    kestrel = fixture_notes["People/Player Characters/Kestrel Ashdown.md"]

    assert kestrel.aliases == ["Kes"]
    assert kestrel.tags == ["pc"]


def test_a_note_without_frontmatter(fixture_notes):
    tobble = fixture_notes["People/NPCs/Southmarch/Old Tobble.md"]

    assert tobble.tags == [] and tobble.aliases == [] and tobble.fields == []
    assert Link("The Drowned Bell", "", "", embed=False) in tobble.links
    assert [s.headings for s in tobble.sections] == [()]


def test_a_location_loses_its_plugin_blocks_and_meta_bind_fields(fixture_notes):
    brinemoor = fixture_notes["Locations/Brinemoor.md"]

    assert brinemoor.tags == ["location", "town"]
    assert brinemoor.fields == [
        ("Region", "Northreach"),
        ("Settlement Size", "Town"),
        ("Primary Language", "Common"),
    ]
    for gone in ("INPUT[", "VIEW[", "Map height", "leaflet", "brinemoor-map", "id:"):
        assert gone not in brinemoor.text
    assert "Map Maths" in brinemoor.text  # a callout's title is text
    assert [s.headings for s in brinemoor.sections] == [(), ("The Docks",), ("The East Gate",)]
    assert brinemoor.sections[1].text.startswith("Fog sits on the docks")
    # Links in plugin blocks don't count; links in the infobox do.
    targets = [link.target for link in brinemoor.links]
    assert "brinemoor-map.png" not in targets
    assert targets.count("Northreach") == 2


def test_a_deitys_heading_facts_stay_in_the_body(fixture_notes):
    sela = fixture_notes["Pantheon/Sela.md"]

    assert sela.fields == []
    assert ("Sela, the Lantern Bearer", "Titles", "Symbol") in [s.headings for s in sela.sections]
    assert "A lantern with a closed shutter." in sela.text


def test_other_plugin_blocks_go(fixture_notes):
    lantern = fixture_notes["Homebrew Magic Items/Lantern of Still Water.md"]
    session = fixture_notes["Session Recaps/Session 01 - Arrival at Brinemoor.md"]

    assert lantern.fields == [("Type", "Wondrous item"), ("Rarity", "Very rare")]
    assert "items:" not in lantern.text
    assert "Frostmonth" not in session.text
    assert session.text.startswith("What Happened")


def test_a_callout_without_a_space_after_the_marker(fixture_notes):
    grit = fixture_notes["Non-RAW Rules/Grit Points.md"]

    assert (
        grit.text == "House rule: once per session a character may spend a Grit Point to "
        "reroll a failed save."
    )


def test_non_ascii_names(fixture_notes):
    assert fixture_notes["People/NPCs/Southmarch/Ælfric Thane.md"].title == "Ælfric Thane"


def test_infobox_fields_in_every_form(fixture_notes):
    aelfric = fixture_notes["People/NPCs/Southmarch/Ælfric Thane.md"]

    # "**Race**: Human" and plain "Languages: ..." as well as "**Race:** Human";
    # a sentence in the infobox isn't a field.
    assert aelfric.fields == [
        ("Race", "Human"),
        ("Occupation", "Toll-keeper of the Southmarch bridge"),
        ("Languages", "Common, Marsh-cant"),
    ]


def test_hash_and_modified_time_come_from_the_file(copy):
    path = copy / "Magics" / "Tidecalling.md"
    os.utime(path, (1_700_000_000, 1_700_000_000))

    note = vault.read_note(copy, "Magics/Tidecalling.md")

    assert note.content_hash == hashlib.sha256(path.read_bytes()).hexdigest()
    assert note.modified_at == datetime.fromtimestamp(1_700_000_000, UTC)


# --- Frontmatter edge cases ------------------------------------------------------------


def test_broken_yaml_is_read_without_its_frontmatter_and_flagged():
    note = parse("---\ntags: [npc\nrace: dwarf\n---\nBorin.\n")

    assert note.tags == []
    assert note.body == "Borin.\n"
    assert note.text == "Borin."
    assert len(note.warnings) == 1
    assert note.warnings[0].startswith("frontmatter isn't valid YAML (line")


def test_frontmatter_that_isnt_properties_is_flagged():
    note = parse("---\n- just\n- a list\n---\nBody.")

    assert note.warnings == ["frontmatter isn't a set of properties; read without it"]
    assert note.body == "Body."


def test_empty_frontmatter_is_fine():
    note = parse("---\n---\nBody.")

    assert note.warnings == [] and note.body == "Body."


def test_frontmatter_holding_only_a_comment_is_fine():
    note = parse("---\n# filled in later\n---\nBody.")

    assert note.warnings == [] and note.tags == [] and note.body == "Body."


def test_an_unclosed_opening_line_is_just_part_of_the_body():
    note = parse("---\nNo closing line here.")

    assert note.body == "---\nNo closing line here."
    assert note.warnings == []


@pytest.mark.parametrize(
    ("tags", "expected"),
    [
        ("npc", ["npc"]),
        ("'npc, harbor #secret'", ["npc", "harbor", "secret"]),
        ("npc  # a YAML comment", ["npc"]),
        ("[npc, NPC, Npc]", ["npc"]),
        ("[npc, 12, null, {a: b}]", ["npc", "12"]),
        ("", []),
        ("'#shop'", ["shop"]),
    ],
)
def test_tags_in_any_form(tags, expected):
    assert parse(f"---\ntags: {tags}\n---\n").tags == expected


def test_a_string_alias_is_one_alias():
    assert parse("---\naliases: the Smith\n---\n").aliases == ["the Smith"]


def test_windows_line_endings_and_a_byte_order_mark(copy):
    (copy / "Windows.md").write_bytes("﻿---\r\ntags: npc\r\n---\r\n# Name\r\nText.\r\n".encode())

    note = vault.read_note(copy, "Windows.md")

    assert note.tags == ["npc"]
    assert note.sections == [Section(("Name",), "Text.")]


def test_bytes_that_arent_utf8_are_replaced_and_flagged(copy):
    (copy / "Latin1.md").write_bytes("Caf\xe9".encode("latin-1"))

    note = vault.read_note(copy, "Latin1.md")

    assert note.text == "Caf�"
    assert note.warnings == ["not valid UTF-8; unreadable characters were replaced"]


# --- Body edge cases -------------------------------------------------------------------


def test_an_empty_note():
    note = parse("")

    assert (note.text, note.sections, note.links, note.fields) == ("", [], [], [])


def test_comments_are_removed():
    note = parse("Seen. %%DM note: unseen%% Also seen.\n<!-- hidden\nacross lines -->\nEnd.")

    assert note.text == "Seen.  Also seen.\n\nEnd."


def test_ordinary_code_blocks_keep_their_text_but_not_their_headings():
    note = parse("Intro.\n```\n# not a heading\n```\n~~~leaflet\nid: x\n~~~\n## Real\nAfter.")

    assert [s.headings for s in note.sections] == [(), ("Real",)]
    assert "# not a heading" in note.sections[0].text
    assert "id: x" not in note.text


def test_embedded_notes_read_as_links_and_images_vanish():
    note = parse("See ![[Old Map.webp]] and ![[Borin Ironhand]] or ![](map.png).")

    assert note.text == "See  and Borin Ironhand or ."
    assert Link("Borin Ironhand", "", "", embed=True) in note.links


def test_a_link_to_a_heading_in_the_same_note():
    note = parse("Back to [[#Top]].")

    assert note.links == [Link("", "Top", "", embed=False)]
    assert note.text == "Back to Top."


def test_headings_reset_the_path_at_their_level():
    note = parse("# A\none\n## B\ntwo\n### C\nthree\n## D\nfour\n# E\nfive")

    assert [s.headings for s in note.sections] == [
        ("A",),
        ("A", "B"),
        ("A", "B", "C"),
        ("A", "D"),
        ("E",),
    ]


def test_a_non_infobox_callout_keeps_its_text_and_its_headings_are_not_sections():
    note = parse("> [!info] Rumors\n> ## Heard at the docks\n> The bell rang twice.\n\nAfter.")

    assert note.sections == [
        Section((), "Rumors\nHeard at the docks\nThe bell rang twice.\n\nAfter.")
    ]


def test_infobox_values_lose_their_link_markup():
    note = parse("> [!infobox]\n> **Home:** [[Brinemoor|the port]]\n> **Note:**   \n")

    assert note.fields == [("Home", "the port")]
    assert note.text == ""


# --- Review fixes (PR #55) -------------------------------------------------------------


@pytest.fixture
def normalization_sensitive(monkeypatch):
    """Make path lookups behave like Linux, where "é" and "e" + accent are different
    names: a path only exists if every part of it is spelled as on disk. macOS
    treats the two as the same, which would hide the problem."""
    real_exists, real_iterdir = vault.Path.exists, vault.Path.iterdir

    def spelled_as_on_disk(path) -> bool:
        return all(
            part.name in os.listdir(part.parent) for part in [path, *path.parents][:-1]
        ) and real_exists(path)

    def exists(self, *args, **kwargs):
        return spelled_as_on_disk(self)

    def iterdir(self):
        if not spelled_as_on_disk(self):
            raise FileNotFoundError(self)
        return real_iterdir(self)

    monkeypatch.setattr(vault.Path, "exists", exists)
    monkeypatch.setattr(vault.Path, "iterdir", iterdir)


def test_decomposed_folder_names_are_found_too(tmp_path, normalization_sensitive):
    tmp_path = tmp_path.resolve()  # /private/var on macOS: every part as on disk
    folder = tmp_path / unicodedata.normalize("NFD", "Café")
    folder.mkdir()
    (folder / unicodedata.normalize("NFD", "Crème.md")).write_text("A note.")

    found = vault.scan(tmp_path)
    note = vault.read_note(tmp_path, found.notes[0])

    assert found.notes == ["Café/Crème.md"]
    assert note.text == "A note."


def test_plugin_blocks_inside_callouts_are_removed():
    note = parse(
        "> [!info] Map\n"
        "> ```leaflet\n"
        "> id: harbor\n"
        "> image: [[Not a real link]]\n"
        "> ```\n"
        "> The harbor at dawn.\n"
        "\n"
        "After."
    )

    assert note.text == "Map\nThe harbor at dawn.\n\nAfter."
    assert note.links == []


def test_a_fence_opened_in_a_callout_ends_with_the_callout():
    note = parse("> ```\n> code in a quote\n\nOutside, after the quote.")

    assert note.text == "code in a quote\n\nOutside, after the quote."


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        (
            "The guard is `INPUT[text:guard]` and carries a silver key.",
            "The guard is and carries a silver key.",
        ),
        ("Distance: `VIEW[{x} / 2][math]`", ""),
        ("Population `= this.population` souls.", "Population souls."),
        ("`$= dv.current().name`", ""),
        ("Plain `code` stays.", "Plain `code` stays."),
    ],
)
def test_inline_queries_go_but_the_rest_of_the_line_stays(line, expected):
    assert parse(line).text == expected


def test_an_impossible_date_in_frontmatter_doesnt_stop_the_read():
    note = parse("---\ntags: npc\ndate: 2026-02-31\n---\nBody.")

    # Dates stay text: the reader never needs them as dates.
    assert note.tags == ["npc"]
    assert note.warnings == []
    assert note.body == "Body."


def test_an_explicit_bad_timestamp_is_flagged_like_broken_yaml():
    note = parse("---\ntags: npc\nwhen: !!timestamp 2026-02-31\n---\nBody.")

    assert note.tags == []
    assert note.warnings == ["frontmatter isn't valid YAML; read without it"]
    assert note.body == "Body."


def test_a_bad_date_doesnt_stop_reading_the_rest_of_the_vault(copy):
    (copy / "Bad date.md").write_text("---\ndate: 2026-02-31\n---\nStill read.")

    _, notes = vault.read_vault(copy)

    assert len(notes) == len(NOTES) + 1


def test_links_inside_inline_queries_are_not_links():
    note = parse("Population `= [[Town]].population` souls, near [[Harbor]].")

    assert note.links == [Link("Harbor", "", "", embed=False)]


def test_an_inline_code_span_of_backticks_is_not_a_fence():
    note = parse("```dataview``` blocks hold queries.\n# Actual lore\nThe bell rang.")

    assert [s.headings for s in note.sections] == [(), ("Actual lore",)]
    assert "The bell rang." in note.text


def test_a_tilde_fence_may_have_backticks_in_its_info():
    note = parse("~~~leaflet `x`\nid: map\n~~~\nAfter.")

    assert note.text == "After."


def test_plugin_blocks_in_nested_callouts_are_removed():
    note = parse(
        "> [!info] Outer\n"
        "> > [!note] Inner\n"
        "> > ```dataview\n"
        "> > LIST FROM [[Not a real link]]\n"
        "> > ```\n"
        "> > Kept.\n"
    )

    assert note.text == "Outer\nInner\nKept."
    assert note.links == []


def test_a_fence_in_a_nested_quote_ends_when_that_quote_does():
    note = parse("> > ```dataview\n> > LIST FROM [[Query]]\n> The king is a ghost.\n")

    assert note.text == "The king is a ghost."
    assert note.links == []


def test_escaped_separators_in_table_links():
    note = parse(
        "| Who | Where |\n"
        "| --- | --- |\n"
        "| [[Borin Ironhand\\|the smith]] | [[Brinemoor#The Docks\\|docks]] |\n"
    )

    assert note.links == [
        Link("Borin Ironhand", "", "the smith", embed=False),
        Link("Brinemoor", "The Docks", "docks", embed=False),
    ]
    assert "| the smith | docks |" in note.text


def test_leaving_a_nested_infobox_returns_to_the_outer_callout():
    note = parse(
        "> [!info] Rumors\n> > [!infobox] Witness\n> > **Name:** Borin\n> The king is a ghost.\n"
    )

    assert note.fields == [("Name", "Borin")]
    assert note.text == "Rumors\nThe king is a ghost."


def test_only_a_bare_run_of_fence_characters_closes_a_fence():
    note = parse(
        "```dataview\n"
        "LIST FROM [[Query]]\n"
        "```not-a-closing-fence\n"
        "WHERE [[Also query]]\n"
        "````\n"
        "# Lore\n"
        "See [[Brinemoor]]."
    )

    assert note.text == "Lore\nSee Brinemoor."
    assert note.links == [Link("Brinemoor", "", "", embed=False)]


def test_a_shorter_run_doesnt_close_a_longer_fence():
    note = parse("````\nshown code\n```\nstill code\n````\nAfter.")

    assert note.text == "shown code\n```\nstill code\nAfter."


def test_a_folder_that_cant_be_listed_is_reported_not_dropped(tmp_path):
    if os.geteuid() == 0:
        pytest.skip("root can list any folder")
    shutil.copytree(VAULT, tmp_path / "v")
    locked = tmp_path / "v" / "Locations"
    locked.chmod(0o000)
    try:
        found = vault.scan(tmp_path / "v")
    finally:
        locked.chmod(0o755)

    assert found.unreadable == ["Locations"]
    assert not any(path.startswith("Locations/") for path in found.notes)


def test_a_readable_vault_has_no_unreadable_folders():
    assert vault.scan(VAULT).unreadable == []


def test_a_vault_folder_that_cant_be_listed_is_reported_as_the_root(tmp_path):
    if os.geteuid() == 0:
        pytest.skip("root can list any folder")
    root = tmp_path / "v"
    root.mkdir()
    root.chmod(0o000)
    try:
        found = vault.scan(root)
    finally:
        root.chmod(0o755)

    assert found.unreadable == [""]
    assert found.notes == []


# --- What's at a path -----------------------------------------------------------------


def test_folder_state_tells_a_folder_from_a_file_and_nothing(tmp_path):
    (tmp_path / "note.md").write_text("A note.")

    assert vault.folder_state(tmp_path) == "folder"
    assert vault.folder_state(tmp_path / "note.md") == "file"
    assert vault.folder_state(tmp_path / "nowhere") == "missing"
    assert vault.folder_state(tmp_path / "note.md" / "inside") == "missing"


def test_folder_state_says_not_allowed_when_a_folder_above_is_closed(tmp_path):
    if os.geteuid() == 0:
        pytest.skip("root can open any folder")
    (tmp_path / "Outer" / "Vault").mkdir(parents=True)
    (tmp_path / "Outer").chmod(0o000)
    try:
        assert vault.folder_state(tmp_path / "Outer" / "Vault") == "not_allowed"
    finally:
        (tmp_path / "Outer").chmod(0o755)


def test_a_note_only_in_icloud_is_listed_as_downloading(tmp_path, monkeypatch):
    (tmp_path / "Here.md").write_text("Local.")
    (tmp_path / "There.md").write_text("Dataless, in real life.")
    monkeypatch.setattr(vault, "cloud_only", lambda full: full.name == "There.md")

    found = vault.scan(tmp_path)

    assert found.notes == ["Here.md", "There.md"]
    assert found.downloading == ["There.md"]


def test_cloud_only_reads_the_dataless_flag(tmp_path, monkeypatch):
    note = tmp_path / "Note.md"
    note.write_text("x")
    assert vault.cloud_only(note) is False
    assert vault.cloud_only(tmp_path / "missing.md") is False

    class Stat:
        st_flags = vault.SF_DATALESS

    monkeypatch.setattr(type(note), "stat", lambda self, **_: Stat())
    assert vault.cloud_only(note) is True
