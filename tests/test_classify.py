"""Classifying vault notes: each note's lore type and DM-only flag, from its folders and tags."""

import pytest

from fixtures import vault_expected
from loreiq_core import vault
from loreiq_core.classify import (
    Classification,
    ClassifyRules,
    classify,
    default_classify_rules,
    folders_of,
)


@pytest.mark.parametrize(("path", "expected"), sorted(vault_expected.NOTES.items()))
def test_every_fixture_note_gets_its_expected_type_and_dm_only_flag(path, expected):
    note = vault.read_note(vault_expected.VAULT, path)

    assert classify(path, note.tags) == Classification(*expected)


def test_the_deepest_folder_named_wins():
    rules = ClassifyRules({"People": "other", "People/NPCs": "npc"}, (), {}, ())

    assert classify("People/NPCs/Far/Someone.md", [], rules).type == "npc"
    assert classify("People/Others/Someone.md", [], rules).type == "other"


def test_folders_match_ignoring_case_and_unicode_form():
    rules = ClassifyRules({"Lieux Élevés": "location"}, ("Lieux Élevés",), {}, ())
    decomposed = "Lieux Élevés/Tour.md"

    assert classify(decomposed.lower(), [], rules) == Classification("location", True)


def test_a_type_tag_overrides_the_folder():
    assert classify("Miscellany/Someone.md", ["NPC"]).type == "npc"


def test_the_first_type_tag_wins_when_two_disagree():
    assert classify("Unsorted/Thing.md", ["harbor", "quest", "npc"]).type == "quest"


def test_tags_that_name_no_type_leave_the_folder_type():
    assert classify("Locations/Somewhere.md", ["harbor"]).type == "location"


def test_an_unlisted_folder_without_type_tags_is_other():
    assert classify("Bestiary/Thing.md", []) == Classification("other", False)


def test_a_note_at_the_vault_root_is_typed_by_tags_alone():
    assert classify("Thing.md", []).type == "other"
    assert classify("Thing.md", ["town"]).type == "location"


def test_dm_only_by_folder_survives_a_type_tag():
    assert classify("People/Bad Guys/Villain.md", ["NPC"]) == Classification("npc", True)


@pytest.mark.parametrize("tag", ["secret", "Secret", "dm-only", "DM-Only"])
def test_dm_only_by_tag(tag):
    assert classify("Locations/Hideout.md", [tag]) == Classification("location", True)


def test_a_folder_name_inside_a_note_name_is_not_a_folder():
    assert classify("Locations.md", []).type == "other"


def test_folders_of_lists_the_deepest_first():
    assert folders_of("A/B/C.md") == ["a/b", "a"]
    assert folders_of("C.md") == []


def test_the_mapping_refuses_a_type_that_does_not_exist():
    with pytest.raises(ValueError, match="dragon"):
        ClassifyRules({"Dragons": "dragon"}, (), {}, ())


def test_the_pack_mapping_loads_and_names_only_known_types():
    rules = default_classify_rules()

    assert rules.folder_types["Recaps 2"] == "recap"
    assert "secret" in rules.dm_only_tags
