-- The [[wikilinks]] between vault notes.
--
-- One row per link in a vault entry's note, in the order written. `target` is the
-- note the link names, as written ("Brinemoor", "Folder/Note"); `to_entry` is the
-- entry it resolves to, or NULL while no note has that name. Every import
-- re-resolves the campaign's links, so a link to a note written later starts
-- working, and a deleted note's incoming links fall back to NULL (SET NULL) until
-- then. Image embeds (![[map.png]]) aren't notes and aren't stored.

CREATE TABLE lore_links (
    from_entry INTEGER NOT NULL REFERENCES lore_entries (id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,                 -- 0, 1, 2... in the note
    target     TEXT    NOT NULL,                 -- as written; '' for [[#Heading]]
    heading    TEXT    NOT NULL DEFAULT '',      -- the #Heading part, if any
    shown      TEXT    NOT NULL DEFAULT '',      -- the |shown text part, if any
    embed      INTEGER NOT NULL DEFAULT 0,       -- ![[Note]]
    to_entry   INTEGER REFERENCES lore_entries (id) ON DELETE SET NULL,
    PRIMARY KEY (from_entry, position),
    CHECK (embed IN (0, 1))
);
CREATE INDEX lore_links_to_entry ON lore_links (to_entry);

-- Notes imported before this migration have no links yet. Forgetting their hashes
-- makes the next import read them again instead of skipping them as unchanged.
UPDATE lore_entries SET content_hash = NULL WHERE source = 'vault';
