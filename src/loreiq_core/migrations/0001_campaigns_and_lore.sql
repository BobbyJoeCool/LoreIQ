-- The first schema: campaigns and their lore entries, with aliases and tags.
-- The diagram and the reasons behind each choice are in docs/ERD.md.

CREATE TABLE campaigns (
    id             INTEGER PRIMARY KEY,
    name           TEXT    NOT NULL,
    description    TEXT    NOT NULL DEFAULT '',
    created_at     TEXT    NOT NULL,           -- UTC, ISO 8601
    updated_at     TEXT    NOT NULL,
    last_opened_at TEXT                        -- which campaign `/` opens
);
CREATE UNIQUE INDEX campaigns_name_unique ON campaigns (name COLLATE NOCASE);

CREATE TABLE lore_entries (
    id          INTEGER PRIMARY KEY,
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
CREATE INDEX lore_entries_by_campaign ON lore_entries (campaign_id, type, name COLLATE NOCASE);

-- Other names for an entry ("Thorin", "the Smith").
CREATE TABLE lore_aliases (
    entry_id INTEGER NOT NULL REFERENCES lore_entries (id) ON DELETE CASCADE,
    alias    TEXT    NOT NULL,
    PRIMARY KEY (entry_id, alias COLLATE NOCASE)
);
CREATE INDEX lore_aliases_by_alias ON lore_aliases (alias COLLATE NOCASE);

-- Tags belong to a campaign and are shared by its entries.
CREATE TABLE tags (
    id          INTEGER PRIMARY KEY,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    name        TEXT    NOT NULL
);
CREATE UNIQUE INDEX tags_unique ON tags (campaign_id, name COLLATE NOCASE);

CREATE TABLE lore_entry_tags (
    entry_id INTEGER NOT NULL REFERENCES lore_entries (id) ON DELETE CASCADE,
    tag_id   INTEGER NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, tag_id)
);
CREATE INDEX lore_entry_tags_by_tag ON lore_entry_tags (tag_id);
