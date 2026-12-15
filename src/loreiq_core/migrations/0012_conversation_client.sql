-- Which app a chat was held in (#108): the web app, or the Obsidian plugin. The
-- server tells them apart by the request's Origin, so a client can't forget to
-- say; History marks the plugin's chats. Chats saved before this were all web.

ALTER TABLE conversations ADD COLUMN client TEXT NOT NULL DEFAULT 'web'
    CHECK (client IN ('web', 'obsidian'));
