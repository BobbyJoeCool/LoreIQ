"""Splitting entries into chunks for the search index."""

import pytest

from fixtures import vault_expected
from loreiq_core import vault
from loreiq_core.chunks import (
    CHUNK_SIZE,
    OVERLAP,
    Chunk,
    chunk_entry,
    chunk_hash,
    embedding_text,
    split_long,
)

NOTE = """\
> [!infobox]
> # Borin Ironhand
> **Race:** Dwarf

Borin runs the forge by the harbour.

## History

He came from the [[Ironhold|mountain halls]] after the war.

### The War

He lost an eye at the Pass. ![[map.png]]

```leaflet
id: brinemoor-map
```

## Secrets

%% DM note: not shown %%
He owes the [[Ashen Guild]] money.
"""


def test_each_section_is_a_chunk_with_its_heading_path():
    chunks = chunk_entry(NOTE, [])

    assert chunks == [
        Chunk("", "Borin runs the forge by the harbour."),
        Chunk("History", "He came from the mountain halls after the war."),
        Chunk("History > The War", "He lost an eye at the Pass."),
        Chunk("Secrets", "He owes the Ashen Guild money."),
    ]


def test_fields_come_first_as_one_chunk():
    chunks = chunk_entry("Some text.", [("Race", "Dwarf"), ("Occupation", "Smith")])

    assert chunks[0] == Chunk("", "Race: Dwarf\nOccupation: Smith")
    assert chunks[1] == Chunk("", "Some text.")


def test_blank_fields_are_left_out():
    assert chunk_entry("", [("Race", " "), ("Age", "40")]) == [Chunk("", "Age: 40")]


def test_an_empty_entry_still_has_one_chunk():
    assert chunk_entry("", []) == [Chunk("", "")]
    assert chunk_entry("## Empty heading\n\n", []) == [Chunk("", "")]


def test_a_heading_with_nothing_under_it_is_only_part_of_the_path():
    chunks = chunk_entry("# People\n## Borin\nThe smith.", [])

    assert chunks == [Chunk("People > Borin", "The smith.")]


def test_a_heading_inside_a_code_block_is_not_a_heading():
    chunks = chunk_entry("Intro.\n\n```\n# not a heading\n```", [])

    assert chunks == [Chunk("", "Intro.\n\n# not a heading")]


def test_a_long_section_is_cut_at_paragraphs_with_overlap():
    paragraphs = [f"Paragraph {n} " + "word " * 60 for n in range(12)]
    text = "\n\n".join(p.strip() for p in paragraphs)

    pieces = split_long(text)

    assert len(pieces) > 1
    assert all(len(piece) <= CHUNK_SIZE + OVERLAP for piece in pieces)
    assert pieces[0].startswith("Paragraph 0")
    for before, after in zip(pieces, pieces[1:], strict=False):
        tail = after.split("Paragraph", 1)[0].strip()
        assert tail and before.endswith(tail)  # starts with the end of the one before
    joined = " ".join(pieces)
    assert all(f"Paragraph {n} " in joined for n in range(12))


def test_a_paragraph_too_long_is_cut_at_sentences():
    sentences = [f"Sentence number {n} tells of the old war." for n in range(80)]
    pieces = split_long(" ".join(sentences))

    assert len(pieces) > 1
    assert all(len(piece) <= CHUNK_SIZE + OVERLAP for piece in pieces)
    assert all(piece.endswith(".") for piece in pieces)  # never mid-sentence


def test_a_sentence_too_long_is_cut_at_words():
    text = " ".join(f"w{n}" for n in range(1000))

    pieces = split_long(text)

    assert all(len(piece) <= CHUNK_SIZE + OVERLAP for piece in pieces)
    assert all(not piece.startswith(" ") and not piece.endswith(" ") for piece in pieces)
    assert {word for piece in pieces for word in piece.split()} == set(text.split())


def test_a_word_longer_than_a_chunk_is_cut_anyway():
    pieces = split_long("x" * (CHUNK_SIZE * 2 + 10))

    assert [len(piece) for piece in pieces] == [CHUNK_SIZE, CHUNK_SIZE, 10]


def test_a_short_section_is_one_piece():
    assert split_long("Short.") == ["Short."]
    assert split_long("x" * CHUNK_SIZE) == ["x" * CHUNK_SIZE]


def test_the_embedded_text_says_whose_chunk_it_is():
    assert embedding_text("Borin", "NPC", Chunk("History > The War", "He lost an eye.")) == (
        "Borin (NPC) > History > The War\n\nHe lost an eye."
    )
    assert embedding_text("Borin", "NPC", Chunk("", "The smith.")) == "Borin (NPC)\n\nThe smith."
    assert embedding_text("Borin", "NPC", Chunk("", "")) == "Borin (NPC)"


@pytest.mark.parametrize(
    "change",
    [
        ("Borin Ironhand", "NPC", Chunk("History", "He came.")),
        ("Borin", "Location", Chunk("History", "He came.")),
        ("Borin", "NPC", Chunk("Past", "He came.")),
        ("Borin", "NPC", Chunk("History", "He left.")),
    ],
)
def test_the_hash_changes_with_name_type_heading_and_text(change):
    original = chunk_hash(embedding_text("Borin", "NPC", Chunk("History", "He came.")))

    assert chunk_hash(embedding_text(*change)) != original


def test_every_fixture_note_chunks_without_losing_a_section():
    for path in vault_expected.NOTES:
        note = vault.read_note(vault_expected.VAULT, path)

        chunks = chunk_entry(note.body, note.fields)

        assert chunks, path
        text = "\n".join(chunk.text for chunk in chunks)
        for section in note.sections:
            assert section.text.split()[0] in text, (path, section.headings)
