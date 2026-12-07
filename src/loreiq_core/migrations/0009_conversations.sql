-- Saved Prep chats: every conversation, so the DM can look back on it.
--
-- A conversation is created with its first message, once the reply has started
-- (a reply that never starts saves nothing, and the message goes back to the
-- DM's text box). The server holds the turns: each chat request names its
-- conversation and sends only the new message.
--
-- `title` starts as the first message, shortened. `updated_at` moves with every
-- saved message; the campaign's "latest" chat is the one with the newest.
--
-- Replies are saved when their stream ends, as the chat screen shows them:
-- "done", "stopped" (the DM pressed Stop; the text so far is kept), or
-- "failed" (the model failed partway). A stop or failure before any text saves
-- nothing: the DM's message goes back to the text box. A failed reply is never
-- sent to the model again. `sources` is a JSON snapshot of
-- the lore a reply was given, as in live_cards.

CREATE TABLE conversations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    title       TEXT    NOT NULL,
    created_at  TEXT    NOT NULL,  -- UTC, ISO 8601
    updated_at  TEXT    NOT NULL   -- UTC, ISO 8601: its newest message
);
CREATE INDEX conversations_campaign ON conversations (campaign_id, updated_at);

CREATE TABLE conversation_messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    role            TEXT    NOT NULL,
    content         TEXT    NOT NULL,
    state           TEXT,             -- replies only: done, stopped or failed
    sources         TEXT,             -- replies only: JSON, as in live_cards
    created_at      TEXT    NOT NULL, -- UTC, ISO 8601
    CHECK (role IN ('user', 'assistant')),
    CHECK (
        (role = 'user' AND state IS NULL AND sources IS NULL)
        OR (role = 'assistant' AND state IN ('done', 'stopped', 'failed') AND sources IS NOT NULL)
    )
);
CREATE INDEX conversation_messages_conversation ON conversation_messages (conversation_id, id);
