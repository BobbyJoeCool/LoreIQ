-- Live cards join the chat history, one entry per day of play.
--
-- A day of play is a run of a campaign's cards with no gap longer than 6 hours,
-- so a session from 7 PM to 1 AM stays one day. The server puts each new card in
-- the campaign's latest day, or starts a new day when that day's last card is
-- more than 6 hours old. `title` stays NULL until the day is over, when the Prep
-- model titles it from its cards; until then the app shows "Live — <date>".
--
-- Clear feed now only clears the Live screen: it sets the cards' cleared_at, and
-- the history keeps them. Cards go when their campaign is deleted.
--
-- live_cards is rebuilt to add day_id NOT NULL (SQLite can't add a NOT NULL
-- column without a default). Existing cards are grouped into days by the same
-- 6-hour rule. Like migration 2, this runs with foreign keys off, so dropping the
-- old table doesn't cascade.

CREATE TABLE live_days (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    title       TEXT,                         -- NULL until the model titles it
    started_at  TEXT    NOT NULL,             -- UTC, ISO 8601: its first card
    updated_at  TEXT    NOT NULL              -- UTC, ISO 8601: its newest card
);
CREATE INDEX live_days_campaign ON live_days (campaign_id, updated_at);

-- Each existing card's day: a new day starts at a campaign's first card and after
-- any gap over 6 hours (0.25 days).
CREATE TEMP TABLE card_days AS
WITH ordered AS (
    SELECT id, campaign_id, created_at,
           CASE WHEN julianday(created_at)
                     - julianday(LAG(created_at) OVER (PARTITION BY campaign_id ORDER BY id))
                     <= 0.25
                THEN 0 ELSE 1 END AS starts_day
    FROM live_cards
)
SELECT id, campaign_id, created_at,
       SUM(starts_day) OVER (PARTITION BY campaign_id ORDER BY id) AS day_number
FROM ordered;

CREATE TEMP TABLE day_ids (campaign_id INTEGER, day_number INTEGER, day_id INTEGER);
INSERT INTO live_days (campaign_id, title, started_at, updated_at)
    SELECT campaign_id, NULL, MIN(created_at), MAX(created_at)
    FROM card_days GROUP BY campaign_id, day_number ORDER BY campaign_id, day_number;
INSERT INTO day_ids (campaign_id, day_number, day_id)
    SELECT c.campaign_id, c.day_number, d.id
    FROM (SELECT campaign_id, day_number, MIN(created_at) AS started_at
            FROM card_days GROUP BY campaign_id, day_number) c
    JOIN live_days d ON d.campaign_id = c.campaign_id AND d.started_at = c.started_at;

-- Card ids are never reused: keep the old table's counter (cleared cards were deleted).
CREATE TEMP TABLE old_sequence AS SELECT seq FROM sqlite_sequence WHERE name = 'live_cards';

CREATE TABLE live_cards_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    day_id      INTEGER NOT NULL REFERENCES live_days (id) ON DELETE CASCADE,
    button      TEXT    NOT NULL,
    input       TEXT    NOT NULL DEFAULT '',  -- the DM's one-line context, if any
    reply       TEXT    NOT NULL,
    state       TEXT    NOT NULL,
    sources     TEXT    NOT NULL DEFAULT '{"entries": [], "search_note": null}',
    created_at  TEXT    NOT NULL,             -- UTC, ISO 8601
    cleared_at  TEXT,                         -- UTC, ISO 8601: when Clear feed hid it
    CHECK (state IN ('done', 'stopped'))
);
INSERT INTO live_cards_new
    (id, campaign_id, day_id, button, input, reply, state, sources, created_at, cleared_at)
    SELECT l.id, l.campaign_id, i.day_id, l.button, l.input, l.reply, l.state, l.sources,
           l.created_at, NULL
    FROM live_cards l
    JOIN card_days c ON c.id = l.id
    JOIN day_ids i ON i.campaign_id = c.campaign_id AND i.day_number = c.day_number;
DROP TABLE live_cards;
ALTER TABLE live_cards_new RENAME TO live_cards;
CREATE INDEX live_cards_campaign ON live_cards (campaign_id, id);
CREATE INDEX live_cards_day ON live_cards (day_id, id);

INSERT INTO sqlite_sequence (name, seq)
    SELECT 'live_cards', seq FROM old_sequence
    WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'live_cards');
UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE((SELECT seq FROM old_sequence), 0))
    WHERE name = 'live_cards';

DROP TABLE card_days;
DROP TABLE day_ids;
DROP TABLE old_sequence;
