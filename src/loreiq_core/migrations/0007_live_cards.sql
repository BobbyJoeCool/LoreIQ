-- The Live feed: one card per quick-button reply, newest first on the Live screen.
--
-- The server saves a card when its reply stream ends: "done" when the reply
-- finished, "stopped" when the DM pressed Stop partway (the text so far is kept).
-- A reply that fails with a model error isn't saved. Cards stay until the DM
-- clears the feed, or the campaign is deleted.
--
-- `button` is the pack's button id ("npc"); the label is looked up in the active
-- pack when shown. `sources` is a JSON snapshot of the lore the reply was given
-- (the stream's sources event), so a reloaded card still shows it even after an
-- entry is renamed or deleted.

CREATE TABLE live_cards (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    button      TEXT    NOT NULL,
    input       TEXT    NOT NULL DEFAULT '',  -- the DM's one-line context, if any
    reply       TEXT    NOT NULL,
    state       TEXT    NOT NULL,
    sources     TEXT    NOT NULL DEFAULT '{"entries": [], "search_note": null}',
    created_at  TEXT    NOT NULL,             -- UTC, ISO 8601
    CHECK (state IN ('done', 'stopped'))
);
CREATE INDEX live_cards_campaign ON live_cards (campaign_id, id);
