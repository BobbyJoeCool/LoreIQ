-- Settings the DM changes on the Settings screen, one row per setting.
--
-- Only changed settings have a row: a setting without one uses its default from
-- the environment (.env), or LoreIQ's built-in default. "Reset to default"
-- deletes the row, so a later change to .env takes effect again.
--
-- Keys name a mode and a setting ("live.model", "prep.keep_alive"); the app
-- checks keys and values before saving, so a new setting needs no migration.

CREATE TABLE app_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL  -- UTC, ISO 8601
);
