"""The search index: lore entries as chunks, with keyword rows and embeddings.

Two halves, so the lore stays searchable by keyword when Ollama isn't running:

- index_entry() rewrites an entry's chunks (lore_chunks) and their keyword rows
  (lore_chunks_fts) in the caller's transaction, whenever the entry is written:
  by the vault import, and by the lore routes for manual entries. A chunk whose
  text is unchanged keeps its id, and with it its embedding.
- The Indexer embeds the chunks that have no vector yet, in the background, after
  every import and save. With Ollama down or the model missing it waits, says why,
  and tries again the next time it's woken.

The vectors live in lore_vectors, a sqlite-vec table made here, not in a
migration: its dimension is fixed when it's created and depends on the model.
search_index records which model built it; when the setting names another model,
the table is rebuilt and every chunk is embedded again.
"""

import asyncio
import contextlib
import json
import logging
import re
import sqlite3
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from fastapi import Request
from sqlite_vec import serialize_float32

from loreiq_core.chunks import Chunk, chunk_entry, chunk_hash, embedding_text
from loreiq_core.db import connect
from loreiq_core.models import EmbedModel, ModelError, ModelNotFound, ModelUnavailable
from loreiq_core.vault import nfc

logger = logging.getLogger(__name__)

VECTORS = "lore_vectors"
BATCH = 16  # chunks per embedding request

# What some models expect in front of a document they embed for search, and in
# front of a search query. Their model cards: nomic-embed-text ("search_document:
# ", "search_query: "), EmbeddingGemma ("title: ... | text: ", "task: search
# result | query: ").
DOCUMENT_PREFIXES = {
    "nomic-embed-text": "search_document: ",
    "embeddinggemma": "title: none | text: ",
}
QUERY_PREFIXES = {
    "nomic-embed-text": "search_query: ",
    "embeddinggemma": "task: search result | query: ",
}


def document_prefix(model: str) -> str:
    """The text the embedding model wants before a note's chunk, if any."""
    return DOCUMENT_PREFIXES.get(model.split(":", 1)[0], "")


def query_prefix(model: str) -> str:
    """The text the embedding model wants before a search query, if any."""
    return QUERY_PREFIXES.get(model.split(":", 1)[0], "")


def type_labels() -> dict[str, str]:
    """The active pack's label for each lore type."""
    from loreiq_core.pack import active_pack, lore_type_labels

    return lore_type_labels(active_pack().lore_types)


# --- Chunks and keyword rows -------------------------------------------------------


def index_entry(db: sqlite3.Connection, entry_id: int) -> None:
    """Rewrite the entry's chunks and keyword rows to match it. Run in the
    transaction that wrote the entry, after its aliases are set."""
    entry = db.execute(
        "SELECT name, type, body, fields FROM lore_entries WHERE id = ?", (entry_id,)
    ).fetchone()
    if entry is None:
        return
    name, kind, body, fields = entry
    aliases = [
        alias
        for (alias,) in db.execute(
            "SELECT alias FROM lore_aliases WHERE entry_id = ? ORDER BY rowid", (entry_id,)
        )
    ]
    chunks = chunk_entry(body, [(item["key"], item["value"]) for item in json.loads(fields)])
    label = type_labels().get(kind, kind)

    old: dict[str, list[int]] = {}
    for chunk_id, digest in db.execute(
        "SELECT id, hash FROM lore_chunks WHERE entry_id = ? ORDER BY position", (entry_id,)
    ):
        old.setdefault(digest, []).append(chunk_id)
    # Rewritten for every chunk, kept or not: the name and aliases are in each row.
    db.executemany(
        "DELETE FROM lore_chunks_fts WHERE rowid = ?",
        [(chunk_id,) for ids in old.values() for chunk_id in ids],
    )

    kept: list[tuple[int, Chunk]] = []
    for position, chunk in enumerate(chunks):
        digest = chunk_hash(embedding_text(name, label, chunk))
        reuse = old.get(digest)
        if reuse:
            chunk_id = reuse.pop(0)
            db.execute("UPDATE lore_chunks SET position = ? WHERE id = ?", (position, chunk_id))
        else:
            (chunk_id,) = db.execute(
                "INSERT INTO lore_chunks (entry_id, position, heading, text, hash)"
                " VALUES (?, ?, ?, ?, ?) RETURNING id",
                (entry_id, position, chunk.heading, chunk.text, digest),
            ).fetchone()
        kept.append((chunk_id, chunk))

    gone = [(chunk_id,) for ids in old.values() for chunk_id in ids]
    db.executemany("DELETE FROM lore_chunks WHERE id = ?", gone)  # the trigger takes FTS rows
    if gone and has_vectors(db):
        db.executemany(f"DELETE FROM {VECTORS} WHERE chunk_id = ?", gone)
    db.executemany(
        "INSERT INTO lore_chunks_fts (rowid, name, aliases, heading, text) VALUES (?, ?, ?, ?, ?)",
        [
            (chunk_id, name, "\n".join(aliases), chunk.heading, chunk.text)
            for chunk_id, chunk in kept
        ],
    )


def unindexed_entries(db: sqlite3.Connection) -> list[int]:
    """Entries with no chunks: written before the index existed. Every indexed
    entry has at least one chunk."""
    return [
        entry_id
        for (entry_id,) in db.execute(
            "SELECT id FROM lore_entries e"
            " WHERE NOT EXISTS (SELECT 1 FROM lore_chunks c WHERE c.entry_id = e.id)"
            " ORDER BY id"
        )
    ]


# --- Vectors -----------------------------------------------------------------------


def has_vectors(db: sqlite3.Connection) -> bool:
    """Whether the vector table exists yet (made with the first embeddings)."""
    return (
        db.execute("SELECT 1 FROM sqlite_master WHERE name = ?", (VECTORS,)).fetchone() is not None
    )


def vector_model(db: sqlite3.Connection) -> tuple[str, int] | None:
    """The model that built lore_vectors and its dimension, or None."""
    row = db.execute("SELECT model, dimensions FROM search_index WHERE id = 1").fetchone()
    return (row[0], row[1]) if row is not None and has_vectors(db) else None


def reset_vectors(db: sqlite3.Connection, model: str, dimensions: int) -> None:
    """An empty lore_vectors for this model."""
    db.execute(f"DROP TABLE IF EXISTS {VECTORS}")
    db.execute(
        f"CREATE VIRTUAL TABLE {VECTORS} USING vec0("
        f"chunk_id INTEGER PRIMARY KEY, embedding float[{int(dimensions)}] distance_metric=cosine)"
    )
    db.execute(
        "INSERT INTO search_index (id, model, dimensions) VALUES (1, ?, ?)"
        " ON CONFLICT (id) DO UPDATE SET model = excluded.model, dimensions = excluded.dimensions",
        (model, dimensions),
    )
    logger.info("search index: embedding with %s (%d dimensions)", model, dimensions)


@dataclass(frozen=True)
class PendingChunk:
    id: int
    text: str  # as the embedding model reads it


def pending_chunks(db: sqlite3.Connection, model: str, limit: int) -> list[PendingChunk]:
    """Chunks with no vector from `model` yet, oldest first."""
    current = vector_model(db)
    missing = (
        f" WHERE NOT EXISTS (SELECT 1 FROM {VECTORS} v WHERE v.chunk_id = c.id)"
        if current is not None and current[0] == model
        else ""
    )
    rows = db.execute(
        "SELECT c.id, c.heading, c.text, e.name, e.type FROM lore_chunks c"
        f" JOIN lore_entries e ON e.id = c.entry_id{missing} ORDER BY c.id LIMIT ?",
        (limit,),
    ).fetchall()
    return [
        PendingChunk(
            chunk_id,
            embedding_text(name, type_labels().get(kind, kind), Chunk(heading, text)),
        )
        for chunk_id, heading, text, name, kind in rows
    ]


def store_vectors(
    db: sqlite3.Connection, model: str, chunks: Sequence[PendingChunk], vectors: list[list[float]]
) -> None:
    """Save the vectors of chunks that still exist, starting lore_vectors over if
    it was built by another model. Runs in the caller's transaction."""
    dimensions = len(vectors[0])
    if vector_model(db) != (model, dimensions):
        reset_vectors(db, model, dimensions)
    # vec0 has no upsert: a chunk embedded by an overlapping pass is replaced.
    db.executemany(f"DELETE FROM {VECTORS} WHERE chunk_id = ?", [(chunk.id,) for chunk in chunks])
    db.executemany(
        f"INSERT INTO {VECTORS} (chunk_id, embedding)"
        " SELECT ?, ? WHERE EXISTS (SELECT 1 FROM lore_chunks WHERE id = ?)",
        [
            (chunk.id, serialize_float32(vector), chunk.id)
            for chunk, vector in zip(chunks, vectors, strict=True)
        ],
    )


def remove_orphan_vectors(db: sqlite3.Connection) -> None:
    """Delete vectors whose chunk is gone."""
    if has_vectors(db):
        db.execute(f"DELETE FROM {VECTORS} WHERE chunk_id NOT IN (SELECT id FROM lore_chunks)")


@dataclass(frozen=True)
class Counts:
    chunks: int
    embedded: int


def campaign_counts(db: sqlite3.Connection, campaign_id: int, model: str) -> Counts:
    """How many of the campaign's chunks there are, and how many `model` embedded."""
    (chunks,) = db.execute(
        "SELECT count(*) FROM lore_chunks c JOIN lore_entries e ON e.id = c.entry_id"
        " WHERE e.campaign_id = ?",
        (campaign_id,),
    ).fetchone()
    embedded = 0
    current = vector_model(db)
    if chunks and current is not None and current[0] == model:
        (embedded,) = db.execute(
            "SELECT count(*) FROM lore_chunks c JOIN lore_entries e ON e.id = c.entry_id"
            f" WHERE e.campaign_id = ? AND EXISTS (SELECT 1 FROM {VECTORS} v"
            " WHERE v.chunk_id = c.id)",
            (campaign_id,),
        ).fetchone()
    return Counts(chunks, embedded)


# --- The background embedder -------------------------------------------------------

IndexState = Literal["ready", "embedding", "waiting"]


class Indexer:
    """Embeds chunks in the background, on the app's event loop.

    poke() wakes it from any thread. A pass indexes entries that have no chunks,
    then embeds every chunk with no vector, BATCH at a time, each batch saved in
    its own short transaction. A ModelError ends the pass: `problem` says why,
    until a later pass gets through.
    """

    def __init__(self, db_path: Path, model: EmbedModel, model_name: str) -> None:
        """An indexer for the database, embedding with the named model; start() begins its work."""
        self.db_path = db_path
        self.model = model
        self.model_name = model_name
        self.problem: str | None = None
        self.working = False
        self.loop: asyncio.AbstractEventLoop | None = None
        self.wake: asyncio.Event | None = None
        self.task: asyncio.Task | None = None
        # Set when no pass is running or due; for tests and shutdown.
        self.settled = threading.Event()
        self.settled.set()

    def start(self) -> None:
        """Start the background task on the running loop, and run a first pass."""
        self.loop = asyncio.get_running_loop()
        self.wake = asyncio.Event()
        self.task = self.loop.create_task(self.run(), name="search-indexer")
        self.poke()

    async def stop(self) -> None:
        """Cancel the background task and wait for it to end."""
        if self.task is not None:
            self.task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.task
        self.settled.set()

    def poke(self) -> None:
        """Start a pass soon. Safe to call from any thread, or after shutdown."""
        if self.loop is None or self.wake is None:
            return
        self.settled.clear()
        try:
            self.loop.call_soon_threadsafe(self.wake.set)
        except RuntimeError:  # the loop has closed: LoreIQ is shutting down
            self.settled.set()

    def state(self, counts: Counts) -> IndexState:
        """The index state the UI shows: ready, embedding, or waiting (for Ollama or a model)."""
        if counts.embedded >= counts.chunks:
            return "ready"
        return "waiting" if self.problem and not self.working else "embedding"

    async def run(self) -> None:
        """The background loop: one indexing pass each time it's poked. An unexpected error is
        logged and reported, not raised."""
        assert self.wake is not None
        while True:
            await self.wake.wait()
            self.wake.clear()
            self.working = True
            try:
                await self.index_pass()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("search index pass failed")
                self.problem = (
                    "Indexing stopped because of an unexpected error. The server log has details."
                )
            finally:
                self.working = False
                if not self.wake.is_set():
                    self.settled.set()

    async def index_pass(self) -> None:
        """Chunk new and changed entries, then embed pending chunks in batches until none are left.
        A model error stops the pass and is kept as the problem."""
        await asyncio.to_thread(self.write, index_unindexed)
        while True:
            batch = await asyncio.to_thread(self.read, pending_chunks, self.model_name, BATCH)
            if not batch:
                self.problem = None
                await asyncio.to_thread(self.write, remove_orphan_vectors)
                return
            prefix = document_prefix(self.model_name)
            try:
                vectors = await self.model.embed(
                    self.model_name, [prefix + chunk.text for chunk in batch]
                )
            except ModelError as error:
                self.problem = describe(error, self.model_name)
                logger.warning("search index waiting: %s", self.problem)
                return
            await asyncio.to_thread(self.write, store_vectors, self.model_name, batch, vectors)

    def read(self, work, *args):
        """Run a read on its own connection, in this thread."""
        db = connect(self.db_path)
        try:
            return work(db, *args)
        finally:
            db.close()

    def write(self, work, *args) -> None:
        """Run a write in one immediate transaction on its own connection, rolling back on any
        error."""
        db = connect(self.db_path)
        db.autocommit = True
        try:
            db.execute("BEGIN IMMEDIATE")
            try:
                work(db, *args)
                db.execute("COMMIT")
            except BaseException:
                db.execute("ROLLBACK")
                raise
        finally:
            db.close()


def index_unindexed(db: sqlite3.Connection) -> None:
    """Re-chunk everything if the chunking rules changed, then chunk each entry not indexed yet."""
    rechunk_if_rules_changed(db)
    for entry_id in unindexed_entries(db):
        index_entry(db, entry_id)


def rechunk_if_rules_changed(db: sqlite3.Connection) -> None:
    """Chunk every entry again if the active pack builds chunks differently from the
    pack the index was built under. Unchanged chunks keep their embeddings."""
    from loreiq_core.pack import active_pack

    rules = active_pack().index_fingerprint
    row = db.execute("SELECT rules FROM search_rules WHERE id = 1").fetchone()
    if row is not None and row[0] == rules:
        return
    entries = [entry_id for (entry_id,) in db.execute("SELECT id FROM lore_entries")]
    for entry_id in entries:
        index_entry(db, entry_id)
    db.execute(
        "INSERT INTO search_rules (id, rules) VALUES (1, ?)"
        " ON CONFLICT (id) DO UPDATE SET rules = excluded.rules",
        (rules,),
    )
    if row is not None:
        logger.info("search index: the pack changed, %d entries chunked again", len(entries))


def describe(error: ModelError, model: str) -> str:
    """Why indexing is waiting, for the UI."""
    if isinstance(error, ModelNotFound):
        return (
            f'The embedding model "{model}" isn\'t installed. Install it with: ollama pull {model}'
        )
    if isinstance(error, ModelUnavailable):
        return "Can't reach Ollama, so new notes can't be embedded yet."
    return f"Ollama couldn't embed the notes: {error}"


def get_indexer(request: Request) -> Indexer:
    """FastAPI dependency: the app's background embedder."""
    return request.app.state.indexer


# --- Keyword search ------------------------------------------------------------------

WORD = re.compile(r"\w+")
HIT_START, HIT_END = "\x02", "\x03"  # around matched words in a snippet; never in notes
SNIPPET_WORDS = 16


@dataclass(frozen=True)
class SnippetPart:
    text: str
    hit: bool


@dataclass(frozen=True)
class TextMatch:
    spread: bool  # no one chunk holds every word: ranks after those that do
    rank: float  # BM25: lower is better
    snippet: list[SnippetPart]

    def order(self) -> tuple[bool, float]:
        """The sort key that puts matches spread over several chunks after single ones, then by
        rank."""
        return (self.spread, self.rank)


def fts_terms(query: str) -> list[str]:
    """The words of a search, as FTS5 strings: each quoted (so nothing typed is
    an operator), the last one a prefix, since it may still be being typed."""
    # NFC first: a decomposed accent ("e" + U+0300) isn't a word character, so it
    # would split "brève" in two. The tokenizer folds the composed form.
    words = WORD.findall(nfc(query))
    return [f'"{word}"' + ("*" if i == len(words) - 1 else "") for i, word in enumerate(words)]


def keyword_search(db: sqlite3.Connection, campaign_id: int, query: str) -> dict[int, TextMatch]:
    """The campaign's entries that hold every word of `query` (in their name,
    aliases, headings or text), with the best match's rank and a snippet of it.

    A chunk with every word ranks first; an entry whose words are spread over
    several chunks still matches, ranked by its best chunk for each word.
    """
    terms = fts_terms(query)
    if not terms:
        return {}

    def best_by_entry(match: str) -> dict[int, tuple[float, str]]:
        """Each entry's best keyword match for the query: its rank and a snippet."""
        best: dict[int, tuple[float, str]] = {}
        for entry_id, rank, snippet in db.execute(
            "SELECT c.entry_id, f.rank,"
            # -1: the snippet comes from whichever column matched best.
            f" snippet(lore_chunks_fts, -1, '{HIT_START}', '{HIT_END}', '…', {SNIPPET_WORDS})"
            " FROM lore_chunks_fts f JOIN lore_chunks c ON c.id = f.rowid"
            " JOIN lore_entries e ON e.id = c.entry_id"
            " WHERE lore_chunks_fts MATCH ? AND e.campaign_id = ?",
            (match, campaign_id),
        ):
            if entry_id not in best or rank < best[entry_id][0]:
                best[entry_id] = (rank, snippet)
        return best

    together = best_by_entry(" AND ".join(terms))
    found = {
        entry_id: TextMatch(False, rank, snippet_parts(text))
        for entry_id, (rank, text) in together.items()
    }
    if len(terms) > 1:
        per_term = [best_by_entry(term) for term in terms]
        spread = set.intersection(*(set(best) for best in per_term)) - set(found)
        for entry_id in spread:
            rank = sum(best[entry_id][0] for best in per_term)
            found[entry_id] = TextMatch(True, rank, snippet_parts(per_term[0][entry_id][1]))
    return found


def snippet_parts(text: str) -> list[SnippetPart]:
    """FTS5's snippet, marked with HIT_START and HIT_END, as plain and matched parts."""
    parts: list[SnippetPart] = []
    for piece in re.split(f"({HIT_START}.*?{HIT_END})", text):
        if piece.startswith(HIT_START):
            parts.append(SnippetPart(piece[1:-1], True))
        elif piece:
            parts.append(SnippetPart(piece, False))
    return parts
