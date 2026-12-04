-- The search index: every lore entry split into chunks, for keyword and vector search.
--
-- A chunk is one section of an entry (its heading path and text), a piece of a long
-- section, or the entry's fields as one line. `hash` is the sha256 of the text sent
-- to the embedding model ("Name (Type) > Heading" and the chunk's text), so a chunk
-- whose text and heading are unchanged keeps its id, and with it its embedding.
-- AUTOINCREMENT: a deleted chunk's id is never handed out again, so an embedding
-- left behind for it can never be mistaken for a new chunk's.
--
-- The embeddings live in a sqlite-vec table, lore_vectors (chunk_id, embedding),
-- created by the app rather than here: its dimension is fixed when it's created
-- and depends on the embedding model (search_index.py).

CREATE TABLE lore_chunks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id INTEGER NOT NULL REFERENCES lore_entries (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,                -- 0, 1, 2... in the entry
    heading  TEXT    NOT NULL DEFAULT '',     -- "History > The War", '' before any heading
    text     TEXT    NOT NULL,
    hash     TEXT    NOT NULL
);
CREATE INDEX lore_chunks_entry ON lore_chunks (entry_id, position);

-- Keyword search (BM25) over each chunk, with its entry's name and aliases, so a
-- name matches every chunk of its entry. rowid = lore_chunks.id. Kept in step
-- with lore_chunks by the app, and by the trigger below. Accents fold: "Elfric"
-- finds "Élfric".
CREATE VIRTUAL TABLE lore_chunks_fts USING fts5 (
    name,
    aliases,
    heading,
    text,
    tokenize = 'unicode61 remove_diacritics 2'
);

-- A chunk's keyword row goes with it, also when its entry is deleted (cascade).
CREATE TRIGGER lore_chunks_delete AFTER DELETE ON lore_chunks BEGIN
    DELETE FROM lore_chunks_fts WHERE rowid = old.id;
END;

-- Which embedding model built lore_vectors, and its dimension. One row, or none
-- before the first embedding. Changing the model empties lore_vectors.
CREATE TABLE search_index (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    model      TEXT    NOT NULL,
    dimensions INTEGER NOT NULL CHECK (dimensions > 0)
);
