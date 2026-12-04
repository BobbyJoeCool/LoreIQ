-- A campaign can read its lore from an Obsidian vault.
--
-- campaigns gains the vault's folder, the campaign's own extra excludes, and a
-- summary of the last finished import. The import's file-by-file details
-- (warnings, skipped files) are kept in memory by the running app, not here.
--
-- lore_entries gains where a vault entry came from (its path inside the vault,
-- unique per campaign), the file's hash and modified time (so an unchanged note
-- is skipped on the next import), and `source` widens to 'vault'. SQLite can't
-- change a CHECK, so lore_entries is rebuilt as in migration 2, and its
-- AUTOINCREMENT counter is carried over so no id is ever handed out again.

ALTER TABLE campaigns ADD COLUMN vault_path TEXT;                    -- absolute folder, or NULL
ALTER TABLE campaigns ADD COLUMN vault_excludes TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(vault_excludes) AND json_type(vault_excludes) = 'array');
ALTER TABLE campaigns ADD COLUMN vault_imported_at TEXT;             -- last finished import
ALTER TABLE campaigns ADD COLUMN vault_note_count INTEGER;           -- notes it imported
ALTER TABLE campaigns ADD COLUMN vault_skipped_count INTEGER;        -- files it skipped
ALTER TABLE campaigns ADD COLUMN vault_warning_count INTEGER;        -- notes with warnings

CREATE TABLE lore_entries_new (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id      INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    type             TEXT    NOT NULL,
    name             TEXT    NOT NULL,
    body             TEXT    NOT NULL DEFAULT '',   -- Markdown
    fields           TEXT    NOT NULL DEFAULT '[]', -- JSON list of {"key", "value"}, in order
    dm_only          INTEGER NOT NULL DEFAULT 0,
    source           TEXT    NOT NULL DEFAULT 'manual',
    vault_file       TEXT,                          -- path inside the vault; vault entries only
    content_hash     TEXT,                          -- sha256 of the file; vault entries only
    file_modified_at TEXT,                          -- the file's modified time; vault entries only
    created_at       TEXT    NOT NULL,
    updated_at       TEXT    NOT NULL,
    CHECK (type IN ('npc', 'pc', 'location', 'faction', 'item',
                    'deity', 'quest', 'recap', 'lore', 'other')),
    CHECK (source IN ('manual', 'vault')),
    CHECK ((source = 'vault') = (vault_file IS NOT NULL)),
    CHECK (dm_only IN (0, 1)),
    CHECK (json_valid(fields) AND json_type(fields) = 'array')
);
INSERT INTO lore_entries_new (id, campaign_id, type, name, body, fields, dm_only, source,
                              created_at, updated_at)
    SELECT id, campaign_id, type, name, body, fields, dm_only, source, created_at, updated_at
    FROM lore_entries;

-- Copying the rows set the new table's counter to the highest id left, which is
-- lower than the old counter when the newest entries were deleted. Keep the old one.
DELETE FROM sqlite_sequence WHERE name = 'lore_entries_new';
UPDATE sqlite_sequence SET name = 'lore_entries_new' WHERE name = 'lore_entries';

DROP TABLE lore_entries;
ALTER TABLE lore_entries_new RENAME TO lore_entries;
CREATE INDEX lore_entries_by_campaign ON lore_entries (campaign_id, type, name COLLATE NOCASE);
CREATE UNIQUE INDEX lore_entries_vault_file ON lore_entries (campaign_id, vault_file);
