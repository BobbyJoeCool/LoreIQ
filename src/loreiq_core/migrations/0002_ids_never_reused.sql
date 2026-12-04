-- Campaign and lore entry ids are never reused.
--
-- A plain INTEGER PRIMARY KEY gives a new row the highest id plus one, so deleting
-- the newest campaign or entry let the next one take its id. An old URL, or an
-- editor still open in another tab, then reached the new row: saving that editor
-- overwrote an entry it never loaded. AUTOINCREMENT never hands out an id twice.
--
-- SQLite can't add AUTOINCREMENT to a table, so both are rebuilt: create the new
-- table, copy the rows, drop the old one, rename. The migration runs with foreign
-- keys off (they're turned on per connection, and the migration's connection
-- doesn't), so dropping the old tables doesn't cascade into aliases and tags, and
-- the child tables' REFERENCES clauses name the tables, so they point at the new
-- ones once renamed. The ids and every column are copied as they are.

CREATE TABLE campaigns_new (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT    NOT NULL,
    description    TEXT    NOT NULL DEFAULT '',
    created_at     TEXT    NOT NULL,           -- UTC, ISO 8601
    updated_at     TEXT    NOT NULL,
    last_opened_at TEXT                        -- which campaign `/` opens
);
INSERT INTO campaigns_new (id, name, description, created_at, updated_at, last_opened_at)
    SELECT id, name, description, created_at, updated_at, last_opened_at FROM campaigns;
DROP TABLE campaigns;
ALTER TABLE campaigns_new RENAME TO campaigns;
CREATE UNIQUE INDEX campaigns_name_unique ON campaigns (name COLLATE NOCASE);

CREATE TABLE lore_entries_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    type        TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    body        TEXT    NOT NULL DEFAULT '',   -- Markdown
    fields      TEXT    NOT NULL DEFAULT '[]', -- JSON list of {"key", "value"}, in order
    dm_only     INTEGER NOT NULL DEFAULT 0,
    source      TEXT    NOT NULL DEFAULT 'manual',
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    CHECK (type IN ('npc', 'pc', 'location', 'faction', 'item',
                    'deity', 'quest', 'recap', 'lore', 'other')),
    CHECK (source IN ('manual')),
    CHECK (dm_only IN (0, 1)),
    CHECK (json_valid(fields) AND json_type(fields) = 'array')
);
INSERT INTO lore_entries_new (id, campaign_id, type, name, body, fields, dm_only, source,
                              created_at, updated_at)
    SELECT id, campaign_id, type, name, body, fields, dm_only, source, created_at, updated_at
    FROM lore_entries;
DROP TABLE lore_entries;
ALTER TABLE lore_entries_new RENAME TO lore_entries;
CREATE INDEX lore_entries_by_campaign ON lore_entries (campaign_id, type, name COLLATE NOCASE);
