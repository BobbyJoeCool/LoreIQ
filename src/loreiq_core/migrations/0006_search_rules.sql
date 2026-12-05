-- Which edition pack rules the search chunks were built under: a fingerprint of the
-- pack's lore-type labels (they're part of each chunk's embedded text) and its vault
-- rules (they decide which blocks a body's chunks leave out). One row, or none before
-- the first index pass. When the active pack's fingerprint differs, every entry is
-- chunked again; a chunk whose text is unchanged keeps its id and its embedding.
--
-- A table of its own rather than a column of search_index: that row exists only
-- once something has been embedded, but keyword chunks exist before that.
CREATE TABLE search_rules (
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    rules TEXT    NOT NULL
);
