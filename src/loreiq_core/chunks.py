"""Splitting a lore entry into chunks for the search index.

A chunk is one section of the entry: the text under a heading, with the path of
headings above it ("History > The War"). A long section is cut into pieces of
about CHUNK_SIZE characters at paragraph, then sentence, then word boundaries;
each piece after the first starts with the last words of the one before it, so
a fact cut in two is still whole in one of them. The entry's fields become a
chunk of their own ("Race: Dwarf", one per line), first.

The text sent to the embedding model starts with "Name (Type) > Heading", so a
chunk that says "He hates the guild" still says who "he" is.

Bodies are read the way the vault reader reads a note: code blocks from plugins,
comments and infobox callouts go, wikilinks become their text.
"""

import hashlib
import re
from dataclasses import dataclass

from loreiq_core.vault import default_rules, parse_blocks, sections

CHUNK_SIZE = 1500
OVERLAP = 200


@dataclass(frozen=True)
class Chunk:
    heading: str  # "History > The War", or "" before the first heading
    text: str


def chunk_entry(body: str, fields: list[tuple[str, str]]) -> list[Chunk]:
    """The entry's chunks, in order. Never empty: an entry with no text at all
    still gets one empty chunk, so its name can be found."""
    chunks = []
    lines = [f"{key}: {value}" for key, value in fields if key.strip() and value.strip()]
    if lines:
        chunks.append(Chunk("", "\n".join(lines)))
    for section in sections(parse_blocks(body, default_rules()).lines):
        heading = " > ".join(title for title in section.headings if title)
        chunks.extend(Chunk(heading, piece) for piece in split_long(section.text))
    return chunks or [Chunk("", "")]


def embedding_text(name: str, type_label: str, chunk: Chunk) -> str:
    """What the embedding model reads for a chunk."""
    title = f"{name} ({type_label})"
    if chunk.heading:
        title += f" > {chunk.heading}"
    return f"{title}\n\n{chunk.text}" if chunk.text else title


def chunk_hash(text: str) -> str:
    """A chunk's content hash (SHA-256), so unchanged chunks keep their embeddings."""
    return hashlib.sha256(text.encode()).hexdigest()


# --- Long sections -------------------------------------------------------------------

PARAGRAPH = re.compile(r"\n\s*\n")
# After ".", "!" or "?" (and any closing quote or bracket), before the next word.
SENTENCE_END = re.compile(r"(?<=[.!?])[\"'”’)\]]*\s+")


def split_long(text: str, size: int = CHUNK_SIZE, overlap: int = OVERLAP) -> list[str]:
    """`text` in pieces of at most `size` characters plus the overlap."""
    if len(text) <= size:
        return [text]
    pieces: list[str] = []
    current = ""
    for unit, joiner in units(text, size):
        if current and len(current) + len(joiner) + len(unit) > size:
            pieces.append(current)
            tail = last_words(current, overlap)
            current = f"{tail} {unit}" if tail else unit
        else:
            current = f"{current}{joiner}{unit}" if current else unit
    if current:
        pieces.append(current)
    return pieces


def units(text: str, size: int) -> list[tuple[str, str]]:
    """Paragraphs, or the sentences of one too long, or the words of a sentence
    too long, each with what joins it to the one before."""
    found = []
    for paragraph in PARAGRAPH.split(text):
        paragraph = paragraph.strip()
        if not paragraph:
            continue
        joiner = "\n\n"
        if len(paragraph) <= size:
            found.append((paragraph, joiner))
            continue
        for sentence in SENTENCE_END.split(paragraph):
            if len(sentence) <= size:
                found.append((sentence, joiner))
            else:
                for index, piece in enumerate(hard_split(sentence, size)):
                    found.append((piece, joiner if index == 0 else " "))
            joiner = " "
    return found


def hard_split(text: str, size: int) -> list[str]:
    """Cut at the last space before `size`, or at `size` when there's none."""
    pieces = []
    while len(text) > size:
        cut = text.rfind(" ", 0, size + 1)
        cut = cut if cut > 0 else size
        pieces.append(text[:cut].rstrip())
        text = text[cut:].lstrip()
    if text:
        pieces.append(text)
    return pieces


def last_words(text: str, limit: int) -> str:
    """The end of `text`, at most `limit` characters, starting at a word."""
    if len(text) <= limit:
        return text
    tail = text[-limit:]
    space = re.search(r"\s", tail)
    return tail[space.end() :].strip() if space else ""
