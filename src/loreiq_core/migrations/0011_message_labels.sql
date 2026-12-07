-- A chat can start from a quick button (#75). The DM's message is then the
-- button's full Prep request, which `content` keeps so later turns send the
-- model exactly what it saw; `label` is how the chat screen and the history
-- show that turn ("🧑 NPC — a dwarf smith"). NULL for every typed message.

ALTER TABLE conversation_messages ADD COLUMN label TEXT
    CHECK (label IS NULL OR role = 'user');
