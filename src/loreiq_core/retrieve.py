"""The lore retriever: given a conversation, the lore worth showing the model.

1. The query is the DM's latest message, plus the exchange before it when the
   latest is short ("make it spookier" means nothing on its own).
2. An entry whose name or alias the query names is included outright.
3. Keyword search (FTS5, BM25) and vector search each give their best chunks;
   reciprocal rank fusion merges the two lists into one score per chunk.
4. Entries linked from the top hits add their opening chunks, at a lower score:
   a question about Borin usually needs a word about his town.
5. Chunks are kept, best first, until the lore budget is used, then grouped by
   entry. Each entry says why it was picked, for the sources line and for tuning.

Vector search needs Ollama and the embedded index. Without them the retriever
still answers from names, keywords and links, and says vector search was skipped.
"""

import json
import math
import re
import sqlite3
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from sqlite_vec import serialize_float32

from loreiq_core.lore import link_aliases
from loreiq_core.models import EmbedModel, Message, ModelError, ModelNotFound, ModelUnavailable
from loreiq_core.search_index import VECTORS, WORD, has_vectors, query_prefix, vector_model
from loreiq_core.vault import nfc

SHORT_MESSAGE_WORDS = 8  # a latest message under this many words brings the exchange before it
NAME_MIN_LETTERS = 3  # shorter names and aliases would match too much
SEARCH_DEPTH = 20  # chunks taken from each search
RRF_K = 60  # reciprocal rank fusion's usual constant: 1 / (60 + rank)
HOP_FROM = 5  # entries whose links are followed
HOP_WEIGHT = 0.5  # a linked entry's score, against the entry that links to it
LORE_BUDGET = 3_000  # tokens of lore
CHARS_PER_TOKEN = 4  # a rough count, close enough for English prose

# Words too common to search by: they'd match nearly every chunk, and rank
# fusion counts a weak match as much as a strong one at the same rank.
STOPWORDS = frozenset(
    "a about all also an and any are as at be been but by can could did do does for from"  # noqa: SIM905
    " had has have he her him his how i if in into is it its me my no not of on or our she"
    " so some tell than that the their them then there these they this those to us was we"
    " were what when where which who whom why will with would you your".split()
)

ReasonKind = Literal["open", "named", "keyword", "meaning", "linked", "recap"]


@dataclass(frozen=True)
class Reason:
    kind: ReasonKind
    via: str | None = None  # for "linked": the entry that links here


@dataclass
class RetrievedChunk:
    id: int
    position: int
    heading: str
    text: str
    score: float


@dataclass
class RetrievedEntry:
    id: int
    name: str
    type: str
    dm_only: bool
    score: float  # its best chunk's
    reasons: list[Reason]
    chunks: list[RetrievedChunk]  # in the entry's order
    vault_file: str | None = None  # its note's path in the vault; None if written in LoreIQ


@dataclass
class Retrieval:
    entries: list[RetrievedEntry] = field(default_factory=list)
    # Why vector search was left out, or None when it ran.
    vector_problem: str | None = None
    # The names the campaign already uses, for a quick button whose template asks
    # for them ({names}) so its suggestions are new ones (#100).
    names: list[str] = field(default_factory=list)


# --- The query ----------------------------------------------------------------------


def query_text(messages: Sequence[Message]) -> str:
    """What to search with: the latest message, after the exchange before it when
    the latest is short."""
    if not messages:
        return ""
    latest = messages[-1].content
    if len(latest.split()) >= SHORT_MESSAGE_WORDS:
        return latest
    before = [m.content for m in messages[-3:-1] if m.role in ("user", "assistant")]
    return "\n\n".join([*before, latest])


def fold(text: str) -> str:
    """For comparing names: case and accents ignored ("Éowyn" is "eowyn")."""
    decomposed = unicodedata.normalize("NFKD", nfc(text))
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


# --- The searches -------------------------------------------------------------------


def named_entries(db: sqlite3.Connection, campaign_id: int, query: str) -> list[int]:
    """Entries whose name, alias or link alias the query names as whole words,
    in the order the query first names them."""
    folded = fold(query)
    names: list[tuple[int, str]] = [
        (row[0], row[1])
        for row in db.execute(
            "SELECT id, name FROM lore_entries WHERE campaign_id = ?"
            " UNION ALL SELECT a.entry_id, a.alias FROM lore_aliases a"
            " JOIN lore_entries e ON e.id = a.entry_id WHERE e.campaign_id = ?",
            (campaign_id, campaign_id),
        )
    ]
    names += [
        (entry_id, alias)
        for entry_id, aliases in link_aliases(db, campaign_id).items()
        for alias in aliases
    ]
    first_seen: dict[int, int] = {}
    for entry_id, name in names:
        wanted = fold(name).strip()
        if sum(char.isalnum() for char in wanted) < NAME_MIN_LETTERS:
            continue
        found = re.search(rf"(?<!\w){re.escape(wanted)}(?!\w)", folded)
        if found and found.start() < first_seen.get(entry_id, math.inf):
            first_seen[entry_id] = found.start()
    return sorted(first_seen, key=first_seen.__getitem__)


def keyword_chunks(
    db: sqlite3.Connection, campaign_id: int, query: str, include_dm_only: bool = True
) -> list[int]:
    """The campaign's best chunks for any word of the query, best first (BM25:
    rare words count for more, so "the" barely matters)."""
    words = [
        word
        for word in dict.fromkeys(word.casefold() for word in WORD.findall(nfc(query)))
        if word not in STOPWORDS
    ]
    if not words:
        return []
    match = " OR ".join(f'"{word}"' for word in words)
    return [
        chunk_id
        for (chunk_id,) in db.execute(
            "SELECT c.id FROM lore_chunks_fts f JOIN lore_chunks c ON c.id = f.rowid"
            " JOIN lore_entries e ON e.id = c.entry_id"
            " WHERE lore_chunks_fts MATCH ? AND e.campaign_id = ? AND (? OR NOT e.dm_only)"
            " ORDER BY f.rank LIMIT ?",
            (match, campaign_id, include_dm_only, SEARCH_DEPTH),
        )
    ]


def vector_chunks(
    db: sqlite3.Connection, campaign_id: int, vector: list[float], include_dm_only: bool = True
) -> list[int]:
    """The campaign's chunks nearest the query vector, nearest first. Measured
    against every embedded chunk of the campaign: exact, and quick at the size
    of a campaign's lore."""
    return [
        chunk_id
        for (chunk_id,) in db.execute(
            f"SELECT c.id FROM {VECTORS} v JOIN lore_chunks c ON c.id = v.chunk_id"
            " JOIN lore_entries e ON e.id = c.entry_id"
            " WHERE e.campaign_id = ? AND (? OR NOT e.dm_only)"
            " ORDER BY vec_distance_cosine(v.embedding, ?) LIMIT ?",
            (campaign_id, include_dm_only, serialize_float32(vector), SEARCH_DEPTH),
        )
    ]


# --- Putting it together ------------------------------------------------------------


@dataclass
class Candidate:
    entry: RetrievedEntry
    named_at: int | None  # its place among the named entries, if named; -1 for the open note
    hits: dict[int, float] = field(default_factory=dict)  # chunk id -> score
    opening: list[int] = field(default_factory=list)  # a named entry's opening chunks


def retrieve(
    db: sqlite3.Connection,
    campaign_id: int,
    query: str,
    vector: list[float] | None,
    *,
    include_dm_only: bool = True,
    budget: int = LORE_BUDGET,
    focus_file: str | None = None,
) -> Retrieval:
    """The lore for `query`, best entries first. `vector` is the query embedded by
    the index's model, or None to search without it. `focus_file` is the note open
    in Obsidian (a vault path): its entry goes first, as a named entry does, under
    the same DM-only and budget rules. A path matching no entry changes nothing."""
    named = named_entries(db, campaign_id, query)
    scores: dict[int, float] = {}
    found_by: dict[int, set[ReasonKind]] = {}
    searches: list[tuple[ReasonKind, list[int]]] = [
        ("keyword", keyword_chunks(db, campaign_id, query, include_dm_only))
    ]
    if vector is not None and has_vectors(db):
        searches.append(("meaning", vector_chunks(db, campaign_id, vector, include_dm_only)))
    for kind, chunk_ids in searches:
        for rank, chunk_id in enumerate(chunk_ids, start=1):
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1 / (RRF_K + rank)
            found_by.setdefault(chunk_id, set()).add(kind)

    candidates: dict[int, Candidate] = {}

    def candidate(entry_id: int) -> Candidate | None:
        """The candidate for an entry, made on first sight; None for an entry outside the campaign,
        or a DM-only entry when those are left out."""
        if entry_id not in candidates:
            row = db.execute(
                "SELECT name, type, dm_only, vault_file FROM lore_entries"
                " WHERE id = ? AND campaign_id = ?",
                (entry_id, campaign_id),
            ).fetchone()
            if row is None or (row["dm_only"] and not include_dm_only):
                return None
            entry = RetrievedEntry(
                entry_id,
                row["name"],
                row["type"],
                bool(row["dm_only"]),
                0,
                [],
                [],
                row["vault_file"],
            )
            candidates[entry_id] = Candidate(entry, None)
        return candidates[entry_id]

    if focus_file:
        row = db.execute(
            "SELECT id FROM lore_entries WHERE campaign_id = ? AND vault_file = ?",
            # Paths are stored in NFC; macOS may send an accented name decomposed.
            (campaign_id, nfc(focus_file)),
        ).fetchone()
        found = candidate(row["id"]) if row else None
        if found is not None:
            found.named_at = -1
            found.entry.reasons.append(Reason("open"))
            found.opening = opening_chunks(db, found.entry.id)
            for chunk_id in found.opening:
                found.hits[chunk_id] = 0.0
    for place, entry_id in enumerate(named):
        found = candidate(entry_id)
        if found is not None:
            if found.named_at is None:  # the open note stays first
                found.named_at = place
            found.entry.reasons.append(Reason("named"))
            # Score 0: being named puts an entry first, but its links rank by
            # what the searches found. A named hub (a town) links to dozens.
            found.opening = opening_chunks(db, entry_id)
            for chunk_id in found.opening:
                found.hits[chunk_id] = 0.0
    for chunk_id, score in scores.items():
        (entry_id,) = db.execute(
            "SELECT entry_id FROM lore_chunks WHERE id = ?", (chunk_id,)
        ).fetchone()
        found = candidate(entry_id)
        if found is None:
            continue
        found.hits[chunk_id] = max(found.hits.get(chunk_id, 0.0), score)
        for kind in ("keyword", "meaning"):
            if kind in found_by[chunk_id] and Reason(kind) not in found.entry.reasons:
                found.entry.reasons.append(Reason(kind))
    for found in candidates.values():
        found.entry.score = max(found.hits.values(), default=0.0)

    follow_links(db, candidate, ranked(candidates.values())[:HOP_FROM])
    return Retrieval(fill(db, ranked(candidates.values()), budget))


def ranked(candidates) -> list[Candidate]:
    """Named entries first, in the order they're named; then by score."""
    return sorted(
        candidates,
        key=lambda c: (c.named_at is None, c.named_at or 0, -c.entry.score, c.entry.id),
    )


def opening_chunks(db: sqlite3.Connection, entry_id: int) -> list[int]:
    """The entry's fields chunk and first section, or its first section alone. The
    chunker puts the fields chunk first whenever a field has a value."""
    (fields,) = db.execute("SELECT fields FROM lore_entries WHERE id = ?", (entry_id,)).fetchone()
    has_fields = any(item["key"].strip() and item["value"].strip() for item in json.loads(fields))
    return [
        chunk_id
        for (chunk_id,) in db.execute(
            "SELECT id FROM lore_chunks WHERE entry_id = ? ORDER BY position LIMIT ?",
            (entry_id, 2 if has_fields else 1),
        )
    ]


def follow_links(db: sqlite3.Connection, candidate, sources: list[Candidate]) -> None:
    """Entries linked from `sources` gain their opening chunks, at HOP_WEIGHT of
    the linking entry's score. "Linked from" is a reason only for an entry found
    no other way."""
    for source in sources:
        linked = [
            to_entry
            for (to_entry,) in db.execute(
                "SELECT DISTINCT to_entry FROM lore_links"
                " WHERE from_entry = ? AND to_entry IS NOT NULL AND to_entry <> from_entry",
                (source.entry.id,),
            )
        ]
        for entry_id in linked:
            found = candidate(entry_id)
            if found is None:
                continue
            score = HOP_WEIGHT * source.entry.score
            for chunk_id in opening_chunks(db, entry_id):
                found.hits[chunk_id] = max(found.hits.get(chunk_id, 0.0), score)
            found.entry.score = max(found.entry.score, score)
            reason = Reason("linked", source.entry.name)
            direct = any(r.kind != "linked" for r in found.entry.reasons)
            if not direct and reason not in found.entry.reasons:
                found.entry.reasons.append(reason)


def estimate_tokens(text: str) -> int:
    """About how many tokens a text takes (CHARS_PER_TOKEN characters each)."""
    return math.ceil(len(text) / CHARS_PER_TOKEN)


def tokens(heading: str, text: str) -> int:
    """About how many tokens a heading and text take together."""
    return estimate_tokens(heading + text)


# What the budget charges: lore as the prompt shows it (prompt.py), "### Heading"
# over each chunk's text, and an entry's "## Name (Type, DM only)" heading once.
def chunk_tokens(heading: str, text: str) -> int:
    """About how many tokens a chunk takes in the prompt, with its heading."""
    return estimate_tokens(f"### {heading}\n{text}\n\n")


def entry_heading_tokens(name: str, kind: str) -> int:
    """About how many tokens an entry's heading takes in the prompt."""
    return estimate_tokens(f"## {name} ({kind}, DM only)\n\n")


def fill(db: sqlite3.Connection, candidates: list[Candidate], budget: int) -> list[RetrievedEntry]:
    """Keep chunks until the budget is used: named entries' first (each one's
    opening, then its other chunks best first), then the best scored. A chunk too
    big for what's left is passed over for smaller ones."""

    def named_order(found: Candidate) -> list[int]:
        """A named entry's chunks in the order they go in: its opening chunks, then the rest by
        score."""
        rest = sorted(set(found.hits) - set(found.opening), key=lambda c: -found.hits[c])
        return [*found.opening, *rest]

    order = [
        (found, chunk_id, found.hits[chunk_id])
        for found in candidates
        if found.named_at is not None
        for chunk_id in named_order(found)
    ] + sorted(
        (
            (found, chunk_id, score)
            for found in candidates
            if found.named_at is None
            for chunk_id, score in found.hits.items()
        ),
        key=lambda item: -item[2],
    )
    left = budget
    kept: dict[int, RetrievedEntry] = {}
    for found, chunk_id, score in order:
        row = db.execute(
            "SELECT position, heading, text FROM lore_chunks WHERE id = ?", (chunk_id,)
        ).fetchone()
        cost = chunk_tokens(row["heading"], row["text"])
        if found.entry.id not in kept:
            cost += entry_heading_tokens(found.entry.name, found.entry.type)
        if cost > left:
            continue
        left -= cost
        entry = kept.setdefault(found.entry.id, found.entry)
        entry.chunks.append(
            RetrievedChunk(chunk_id, row["position"], row["heading"], row["text"], score)
        )
    for entry in kept.values():
        entry.chunks.sort(key=lambda chunk: chunk.position)
    return [found.entry for found in candidates if found.entry.id in kept]


# --- With the embedding model ---------------------------------------------------------


async def find_lore(
    db: sqlite3.Connection,
    campaign_id: int,
    messages: Sequence[Message],
    model: EmbedModel,
    model_name: str,
    *,
    include_dm_only: bool = True,
    budget: int = LORE_BUDGET,
    focus_file: str | None = None,
) -> Retrieval:
    """retrieve() for a conversation, with the query embedded when the index was
    built by `model_name` and Ollama answers. `focus_file` as in retrieve()."""
    query = query_text(messages)
    vector, problem = None, None
    built = vector_model(db)
    has_lore = db.execute(
        "SELECT 1 FROM lore_chunks c JOIN lore_entries e ON e.id = c.entry_id"
        " WHERE e.campaign_id = ? LIMIT 1",
        (campaign_id,),
    ).fetchone()
    if not WORD.search(query) or not has_lore:
        pass  # nothing to search for, or nothing to search
    elif built is None or built[0] != model_name:
        problem = f'No lore has been embedded with "{model_name}" yet.'
    else:
        try:
            [vector] = await model.embed(model_name, [query_prefix(model_name) + query])
        except ModelError as error:
            problem = vector_problem(error, model_name)
    found = retrieve(
        db,
        campaign_id,
        query,
        vector,
        include_dm_only=include_dm_only,
        budget=budget,
        focus_file=focus_file,
    )
    found.vector_problem = problem
    return found


def vector_problem(error: ModelError, model: str) -> str:
    """Why meaning search was left out, for the reply's search note."""
    if isinstance(error, ModelNotFound):
        return f'The embedding model "{model}" isn\'t installed.'
    if isinstance(error, ModelUnavailable):
        return "Can't reach Ollama."
    return f"Ollama couldn't embed the question: {error}"
