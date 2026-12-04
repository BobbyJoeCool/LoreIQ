"""The fixture vault covers every rule the importer has to handle, and its answer
key (tests/fixtures/vault_expected.py) matches the files that are actually there."""

import re
from pathlib import Path

from fixtures.vault_expected import LINK_ALIASES, MISSING_LINK_TARGETS, NOTES, SKIPPED, VAULT

LINK = re.compile(r"(!?)\[\[([^\]|#]*)(#[^\]|]*)?(\|[^\]]*)?\]\]")


def text(path: str) -> str:
    return (VAULT / path).read_text(encoding="utf-8")


def all_files() -> set[str]:
    return {p.relative_to(VAULT).as_posix() for p in VAULT.rglob("*") if p.is_file()}


def links() -> list[tuple[str, str, str, str, str]]:
    """(note, embed mark, target, #heading, |shown) for every link in the notes."""
    return [(note, *match) for note in NOTES for match in LINK.findall(text(note))]


def test_the_answer_key_lists_every_file_exactly_once():
    assert set(NOTES).isdisjoint(SKIPPED)
    assert set(NOTES) | set(SKIPPED) == all_files()


def test_every_folder_rule_is_exercised():
    folders = {path.split("/")[0] for path in NOTES} | {
        "/".join(path.split("/")[:2]) for path in NOTES if path.startswith("People/")
    }

    assert folders >= {
        "People/NPCs",
        "People/Player Characters",
        "People/Bad Guys",
        "Locations",
        "Planes of Existance",
        "Organizations",
        "Pantheon",
        "Plotlines and Quests",
        "Session Recaps",
        "Recaps 2",
        "History and Lore",
        "World Information",
        "Magics",
        "Stories",
        "Homebrew Magic Items",
        "Miscellany",
        "Non-RAW Rules",
    }
    # Unlisted folders, typed by a tag or not at all.
    assert {"Bestiary", "Unsorted"} <= folders


def test_every_lore_type_and_both_dm_only_signals_appear():
    assert {kind for kind, _ in NOTES.values()} == {
        "npc",
        "pc",
        "location",
        "faction",
        "item",
        "deity",
        "quest",
        "recap",
        "lore",
        "other",
    }
    dm_only = {path for path, (_, secret) in NOTES.items() if secret}
    assert any(path.startswith("People/Bad Guys/") for path in dm_only)
    assert any("secret" in text(path) for path in dm_only)


def test_frontmatter_comes_in_every_form_and_sometimes_not_at_all():
    bodies = [text(path) for path in NOTES]

    assert any(re.search(r"^tags: \w", body, re.MULTILINE) for body in bodies)  # one value
    assert any(re.search(r"^tags:\n  - ", body, re.MULTILINE) for body in bodies)  # list
    assert any(re.search(r"^tags: \[", body, re.MULTILINE) for body in bodies)  # flow list
    assert any(re.search(r"^aliases:", body, re.MULTILINE) for body in bodies)
    assert any(not body.startswith("---") for body in bodies)


def test_obsidian_markup_the_reader_must_clean_up_is_present():
    every = "\n".join(text(path) for path in NOTES)

    for block in ("```leaflet", "```calendarium", "```ccard"):
        assert block in every
    assert "> [!infobox|right wikipedia]+" in every  # the callout header form
    assert ">[!NOTE]" in every  # a callout without the space
    assert "`INPUT[" in every and "`VIEW[" in every  # Meta Bind inline fields
    assert re.search(r"^> \*\*Hair Color:\*\*\s*$", every, re.MULTILINE)  # empty field


def test_links_come_in_every_shape():
    found = links()

    assert any(embed == "!" for _, embed, *_ in found)  # ![[image.png]]
    assert any(heading for *_, heading, _ in found)  # [[Note#Heading]]
    assert any(shown for *_, shown in found)  # [[Note|shown]]
    assert any(heading and shown for *_, heading, shown in found)  # [[Note#H|shown]]


def test_missing_targets_and_duplicate_names_are_present():
    titles = [Path(path).stem for path in NOTES]
    targets = {target for _, embed, target, _, _ in links() if not embed}

    assert targets >= MISSING_LINK_TARGETS
    assert not MISSING_LINK_TARGETS & set(titles)
    assert "Brinemoor" in {title for title in titles if titles.count(title) > 1}


def test_shown_text_repeats_enough_to_become_an_alias():
    for target, aliases in LINK_ALIASES.items():
        for alias in aliases:
            uses = [n for n, _, t, _, shown in links() if t == target and shown == f"|{alias}"]
            assert len(uses) >= 2, (target, alias)


def test_it_holds_no_real_campaign_content():
    """The repo is public: the fixture is an invented world, never a real vault."""
    every = "\n".join(
        (VAULT / path).read_text(encoding="utf-8", errors="ignore") for path in all_files()
    )

    assert "Zaonus" not in every
    assert "Vellmark" in every
