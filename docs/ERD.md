# LoreIQ Database

How LoreIQ stores what it knows: the tables, how they relate, and why they're shaped this way. The diagram below is [`ERD.mmd`](ERD.mmd), embedded; a test fails if the two ever differ, or if either drifts from the real schema.

**Schema version 12** (`src/loreiq_core/migrations/0001_campaigns_and_lore.sql`, `0002_ids_never_reused.sql`, `0003_obsidian_vault.sql`, `0004_lore_links.sql`, `0005_search_index.sql`, `0006_search_rules.sql`, `0007_live_cards.sql`, `0008_app_settings.sql`, `0009_conversations.sql`, `0010_live_days.sql`, `0011_message_labels.sql`, then `0012_conversation_client.sql`), plus `lore_vectors`, which LoreIQ creates itself once it knows the embedding model.

## Contents

- [The Diagram](#the-diagram)
- [The Big Idea](#the-big-idea)
- [Tables](#tables)
- [Relationships and Deleting](#relationships-and-deleting)
- [Design Choices](#design-choices)
- [Where the Database Lives](#where-the-database-lives)
- [Connections](#connections)
- [Migrations and Backups](#migrations-and-backups)
- [What Comes Next](#what-comes-next)

## The Diagram

```mermaid
erDiagram
    campaigns ||--o{ lore_entries : "holds"
    campaigns ||--o{ tags : "defines"
    campaigns ||--o{ live_cards : "keeps the Live feed of"
    campaigns ||--o{ live_days : "keeps the days of play of"
    live_days ||--o{ live_cards : "groups"
    campaigns ||--o{ conversations : "keeps the chats of"
    conversations ||--o{ conversation_messages : "is made of"
    lore_entries ||--o{ lore_aliases : "is also called"
    lore_entries ||--o{ lore_entry_tags : "is tagged with"
    tags ||--o{ lore_entry_tags : "is applied by"
    lore_entries ||--o{ lore_links : "links out with"
    lore_entries |o--o{ lore_links : "is the target of"
    lore_entries ||--o{ lore_chunks : "is split into"
    lore_chunks ||--|| lore_chunks_fts : "is found by keyword in"
    lore_chunks ||--o| lore_vectors : "is embedded in"

    campaigns {
        INTEGER id PK "never reused"
        TEXT name UK "unique, ignoring case"
        TEXT description "read by the Co-DM"
        TEXT created_at "UTC, ISO 8601"
        TEXT updated_at "UTC, ISO 8601"
        TEXT last_opened_at "nullable; which campaign opens first"
        TEXT vault_path "nullable; the Obsidian vault folder"
        TEXT vault_excludes "JSON list of extra paths to leave out"
        TEXT vault_imported_at "nullable; last finished import"
        INTEGER vault_note_count "nullable; notes it imported"
        INTEGER vault_skipped_count "nullable; files it left out"
        INTEGER vault_warning_count "nullable; notes read with a warning"
    }

    lore_entries {
        INTEGER id PK "never reused"
        INTEGER campaign_id FK
        TEXT type "npc, pc, location, faction, item, deity, quest, recap, lore, other"
        TEXT name "may repeat"
        TEXT body "Markdown"
        TEXT fields "JSON list of key and value, in order"
        INTEGER dm_only "0 or 1"
        TEXT source "manual or vault; recap later"
        TEXT vault_file "nullable; path inside the vault, unique per campaign"
        TEXT content_hash "nullable; sha256 of the vault file + rules fingerprint"
        TEXT file_modified_at "nullable; when the vault file changed"
        TEXT created_at "UTC, ISO 8601"
        TEXT updated_at "UTC, ISO 8601"
    }

    lore_aliases {
        INTEGER entry_id PK, FK
        TEXT alias PK "unique per entry, ignoring case"
    }

    tags {
        INTEGER id PK
        INTEGER campaign_id FK
        TEXT name "unique per campaign, ignoring case"
    }

    lore_entry_tags {
        INTEGER entry_id PK, FK
        INTEGER tag_id PK, FK
    }

    lore_links {
        INTEGER from_entry PK, FK "the vault note the link is in"
        INTEGER position PK "0, 1, 2... in the note"
        TEXT target "the note it names, as written"
        TEXT heading "the #Heading part, or empty"
        TEXT shown "the |shown text part, or empty"
        INTEGER embed "0 or 1"
        INTEGER to_entry FK "nullable; the entry it resolves to"
    }

    lore_chunks {
        INTEGER id PK "never reused"
        INTEGER entry_id FK
        INTEGER position "0, 1, 2... in the entry"
        TEXT heading "the heading path, or empty"
        TEXT text "a section, a piece of one, or the fields"
        TEXT hash "sha256 of the text the model embeds"
    }

    lore_chunks_fts {
        TEXT name "FTS5; rowid is the chunk's id"
        TEXT aliases "the entry's aliases"
        TEXT heading
        TEXT text
    }

    lore_vectors {
        INTEGER chunk_id PK "sqlite-vec; created by the app"
        FLOAT embedding "one vector, cosine distance"
    }

    search_index {
        INTEGER id PK "always 1"
        TEXT model "the model that built lore_vectors"
        INTEGER dimensions "its vectors' length"
    }

    search_rules {
        INTEGER id PK "always 1"
        TEXT rules "fingerprint of the pack rules chunks were built under"
    }

    live_days {
        INTEGER id PK "never reused"
        INTEGER campaign_id FK
        TEXT title "null until the model titles it"
        TEXT started_at "UTC, ISO 8601: its first card"
        TEXT updated_at "UTC, ISO 8601: its newest card"
    }

    live_cards {
        INTEGER id PK "never reused"
        INTEGER campaign_id FK
        INTEGER day_id FK "its day of play"
        TEXT button "the pack's button id"
        TEXT input "the DM's one-line context, or empty"
        TEXT reply "the options, as the model wrote them"
        TEXT state "done or stopped"
        TEXT sources "JSON snapshot of the lore it was given"
        TEXT created_at "UTC, ISO 8601"
        TEXT cleared_at "when Clear feed hid it, or null"
    }

    conversations {
        INTEGER id PK "never reused"
        INTEGER campaign_id FK
        TEXT title "the first message, shortened"
        TEXT created_at "UTC, ISO 8601"
        TEXT updated_at "its newest message"
        TEXT client "web or obsidian"
    }

    conversation_messages {
        INTEGER id PK "never reused; the order"
        INTEGER conversation_id FK
        TEXT role "user or assistant"
        TEXT content "the full text the model gets"
        TEXT state "replies: done, stopped or failed"
        TEXT sources "replies: JSON snapshot of the lore"
        TEXT created_at "UTC, ISO 8601"
        TEXT label "quick-button turns: what the chat shows"
    }

    app_settings {
        TEXT key PK "e.g. live.model, lan.pairing_token"
        TEXT value
        TEXT updated_at "UTC, ISO 8601"
    }
```

How to read it: `||--o{` means "one to zero or more", and `|o--o{` "zero or one to zero or more" (a link may point at no entry yet). One campaign holds any number of lore entries; each lore entry belongs to exactly one campaign. `PK` is a primary key, `FK` a foreign key, `UK` a unique key.

## The Big Idea

Everything LoreIQ knows about a world is a **lore entry**: an NPC, a town, a god, a session recap. Entries belong to a **campaign**, and a campaign is the unit everything else hangs off: the chat runs inside one, and deleting one removes everything in it.

Every kind of lore goes in the same table, whoever wrote it. Entries are either written in LoreIQ (`source = 'manual'`) or imported from the campaign's Obsidian vault (`source = 'vault'`). Later, recaps drafted from a session log join the same table with their own `source`. Search, prompts and the lore screens read one table instead of combining several.

## Tables

### `campaigns`

One row per campaign.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER | Primary key, never reused (`AUTOINCREMENT`) |
| `name` | TEXT | 1–60 characters (names saved before that cap may be up to 100); unique, ignoring case |
| `description` | TEXT | Up to 2,000 characters, may be empty. Sent to the model with every chat message, so a line like "low magic, grim, the gods are dead" shapes every answer |
| `created_at`, `updated_at` | TEXT | UTC timestamps, ISO 8601 |
| `last_opened_at` | TEXT | When the campaign was last opened, or empty. LoreIQ opens the most recent one at start, on any device |
| `vault_path` | TEXT | The campaign's Obsidian vault: an absolute folder path on the Mac running LoreIQ, or empty. Only a request from that Mac may set it |
| `vault_excludes` | TEXT | The campaign's own extra paths or globs to leave out of the import (`["Drafts/*"]`), as a JSON list. The CoDM pack's skip list applies on top |
| `vault_imported_at`, `vault_note_count`, `vault_skipped_count`, `vault_warning_count` | TEXT, INTEGER | A summary of the last import that finished: when, how many notes it holds, how many files it left out, how many notes it read with a warning. Empty until the first import. The file-by-file list stays in the running app's memory |

### `lore_entries`

One row per piece of lore.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER | Primary key, never reused (`AUTOINCREMENT`) |
| `campaign_id` | INTEGER | The campaign it belongs to |
| `type` | TEXT | One of ten: `npc`, `pc` (player character), `location`, `faction`, `item`, `deity`, `quest` (plot or quest), `recap` (session recap), `lore` (world lore), `other` |
| `name` | TEXT | 1–200 characters. Names may repeat: two NPCs called Tom in different towns are normal |
| `body` | TEXT | Markdown, up to 50,000 characters |
| `fields` | TEXT | Structured facts as an ordered JSON list, e.g. `[{"key": "Race", "value": "Dwarf"}, {"key": "Occupation", "value": "Smith"}]`. Up to 50, kept in the order written |
| `dm_only` | INTEGER | 1 for secrets (villains, plot twists) that player-facing features must leave out |
| `source` | TEXT | Where it came from: `manual` (written in LoreIQ) or `vault` (imported, read-only in LoreIQ) |
| `vault_file` | TEXT | A vault entry's path inside the vault (`People/NPCs/Borin Ironhand.md`), unique per campaign; empty for manual entries |
| `content_hash` | TEXT | A vault entry's file hash (SHA-256) and the fingerprint of the edition pack's vault rules it was imported under (`<hash>:<fingerprint>`). A re-import skips a note only when both match, so new rules reach unchanged notes; a renamed note is matched by the file hash alone |
| `file_modified_at` | TEXT | When a vault entry's file last changed |
| `created_at`, `updated_at` | TEXT | UTC timestamps, ISO 8601 |

### `lore_aliases`

Other names for an entry ("Thorin", "the Smith"). The primary key is the entry and the alias together, so an entry can't list the same alias twice (ignoring case). Up to 20 per entry, 100 characters each.

### `tags` and `lore_entry_tags`

Tags belong to a campaign and are shared by its entries: `tags` holds each tag once per campaign (unique, ignoring case), and `lore_entry_tags` links entries to tags (many to many). Up to 30 tags per entry, 100 characters each. A tag is removed when its last entry drops it, so the tag list never fills with dead tags.

### `lore_links`

The `[[wikilinks]]` in vault notes, one row per link, in the order written. Links come from vault notes and point at vault notes, as in Obsidian; hand-written entries take no part.

| Column | Type | Notes |
| --- | --- | --- |
| `from_entry`, `position` | INTEGER | The note the link is in, and its place there; together the primary key |
| `target` | TEXT | The note the link names, as written: `Brinemoor`, or a path inside the vault when a name is ambiguous. Empty for `[[#Heading]]`, a link within the note |
| `heading`, `shown` | TEXT | The `#Heading` and `|shown text` parts, or empty |
| `embed` | INTEGER | 1 for `![[Note]]`. Image and other file embeds aren't notes and aren't stored |
| `to_entry` | INTEGER | The entry the link resolves to, or empty while no note has that name |

**Resolving like Obsidian:** by file name, ignoring case; a path in the link picks among notes with the same name; otherwise the note nearest the vault's root wins. Every import re-resolves all of a campaign's links, so a link to a note written later starts working, and a renamed note is found under its new name.

**Link aliases aren't stored.** Text shown for the same note at least twice (`[[Borin Ironhand|the smith]]`) counts as another name for it. It's worked out from `lore_links` when an entry is read, so it can never go stale.

### `lore_chunks`

The search index: every entry, vault or hand-written, split into chunks. A chunk is one section of the entry (the text under a heading), a piece of a long section (about 1,500 characters, at paragraph or sentence boundaries, starting with the last words of the piece before), or the entry's fields as one chunk ("Race: Dwarf", a line each). Every entry has at least one chunk, even an empty one, so its name can be found.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER | Primary key, never reused (`AUTOINCREMENT`), so a vector left behind for a deleted chunk can't be taken for a new one |
| `entry_id`, `position` | INTEGER | The entry, and the chunk's place in it |
| `heading` | TEXT | The headings above the chunk, joined: `History > The War`. Empty before the first heading and for the fields |
| `text` | TEXT | The chunk's text, cleaned the way the vault reader cleans a note: wikilinks become their text, plugin blocks and infoboxes go |
| `hash` | TEXT | SHA-256 of what the embedding model reads: `Name (Type) > Heading`, then the text. When an entry changes, a chunk with the same hash keeps its id and its vector, so only changed chunks are embedded again |

Chunks are written in the same transaction as their entry: by the vault import for each changed note, and by the lore routes when a hand-written entry is saved.

### `lore_chunks_fts`

An FTS5 full-text table for keyword search, one row per chunk (its `rowid` is the chunk's id), with the entry's name and aliases in every row so a name finds all of its entry's chunks. SQLite ranks matches with BM25. Accents fold (`Elfric` finds `Élfric`). A trigger deletes a chunk's row with the chunk, including when a cascade deletes the chunk with its entry.

### `lore_vectors`, `search_index` and `search_rules`

`lore_vectors` is a [sqlite-vec](https://github.com/asg017/sqlite-vec) table: one embedding per chunk, from the Ollama model named by `LOREIQ_EMBED_MODEL`, compared by cosine distance. A vector table's length is fixed when it's created and depends on the model (768 for `embeddinggemma`, the default), so LoreIQ creates it rather than a migration. `search_index` holds one row: the model that built `lore_vectors` and its length. When the setting names a different model, LoreIQ drops `lore_vectors`, creates it again for the new model, and embeds every chunk.

`search_rules` holds one row: a fingerprint of the edition pack rules the chunks were built under, its lore-type labels (part of each chunk's embedded text) and its vault rules (which blocks a body's chunks leave out). When the active pack's fingerprint differs, LoreIQ chunks every entry again on its next index pass; a chunk whose text is unchanged keeps its id and its embedding. It's a table of its own because `search_index` has a row only once something has been embedded, while keyword chunks exist before that.

Embedding happens in the background, after every import and save, a batch at a time, so search by keyword works at once and by meaning a little later. A chunk without a vector is simply waiting: when Ollama isn't running or the model isn't installed, the vault panel says so and the next import or save tries again. Vectors of deleted chunks are removed at the end of each pass.

### `live_cards`

The Live feed: one card per quick-button reply. The API pages them newest first; the Live screen shows them like a chat, newest at the bottom. The server saves a card when its reply stream ends, `done` when the reply finished and `stopped` when the DM pressed Stop partway (the text so far is kept); a reply that fails with a model error isn't saved. `button` is the edition pack's button id, and the screen shows the active pack's label for it. `sources` is a JSON snapshot of the lore the reply was given, so a card keeps its sources after a reload even if an entry is later renamed or deleted. Clear feed only hides cards from the Live screen by setting `cleared_at`; the chat history keeps them, so cards go only with their campaign.

### `live_days`

Live cards in the chat history, one entry per day of play. A day is a run of a campaign's cards with no gap longer than 6 hours, so a session that runs past midnight stays one day. When a card is saved, the server puts it in the campaign's latest day, or starts a new one if that day's last card is more than 6 hours old (migration 10 grouped existing cards the same way, rebuilding `live_cards` to add `day_id`). `title` stays null while the day is going, and the app shows "Live — Dec 6"; once the day is over, the Prep model titles it from its cards, in the background, the next time the History screen lists the days. `campaign_id` stays on `live_cards` too, so the Live feed pages through a campaign's cards without a join.

### `conversations` and `conversation_messages`

Every Prep chat, saved so the DM can look back on it. The server holds the conversation: each chat message names its conversation, and the server reads the earlier turns from here to send to the model. A conversation is created once its first reply starts, so a reply that never starts (Ollama down, Stop pressed first) leaves nothing behind. `title` starts as the first message, shortened to about 60 characters at a word break. `updated_at` moves with every saved message, and the chat screen continues the conversation with the newest one.

A message is the DM's (`user`) or a reply (`assistant`), in the order of its `id`. Replies are saved when their stream ends, the way the chat screen shows them: `done`; `stopped` with the text so far when the DM pressed Stop; or `failed` when the model failed partway, kept to read but never sent to the model again. A stop or a failure before any text saves neither the message nor the reply, because the chat screen puts the message back in the text box to try again. A reply's `sources` is a JSON snapshot of the lore it was given, as in `live_cards`. A `CHECK` keeps `state` and `sources` on replies only.

A chat can start from a quick button. That first message's `content` is the button's full Prep request, so later turns send the model exactly what it saw even if the pack's template changes, and `label` is the short form the chat screen and the history show ("🧑 NPC — a dwarf smith"). `label` is NULL for every typed message, and a `CHECK` keeps it on the DM's messages only. The conversation's stand-in `title` comes from the label.

`client` says which app the chat was held in: `web`, or `obsidian` for the Obsidian plugin (migration 12; earlier chats are `web`). The server sets it from the request's Origin header, not from anything the client sends, and History marks the plugin's chats.

### `app_settings`

Settings the DM changes on the Settings screen: today each mode's model, keep-alive, provider and HailIQ alias (`prep.model`, `live.keep_alive`, `live.provider`, `prep.alias`...), the choices for every HailIQ reply (`hailiq.paid_replies`, `hailiq.privacy`), whether the DM has confirmed that notes may be sent to HailIQ (`hailiq.confirmed`), plus `lan.pairing_token`, the secret a phone's QR code carries to pair it for LAN access. The token's row is made the first time a phone could pair, and "Unpair all devices" replaces its value, which cuts off every paired phone at once. Only a changed setting has a row; one without uses its default from the environment (`.env`) or LoreIQ's built-in default, and "Reset to default" deletes the row, so a later change to `.env` takes effect again. It's a key/value table rather than one column per setting so that a new setting needs no migration; LoreIQ checks each key and value before saving, and ignores a stored value it doesn't recognize (one another version saved) in favor of the default. It belongs to no campaign: the models are the same whichever campaign is open.

## Relationships and Deleting

| From | To | Kind | On delete |
| --- | --- | --- | --- |
| `lore_entries.campaign_id` | `campaigns.id` | many to one | Deleting a campaign deletes its entries |
| `tags.campaign_id` | `campaigns.id` | many to one | ...and its tags |
| `live_cards.campaign_id` | `campaigns.id` | many to one | ...and its Live feed |
| `live_days.campaign_id` | `campaigns.id` | many to one | ...and its days of play |
| `live_cards.day_id` | `live_days.id` | many to one | Deleting a day of play deletes its cards |
| `conversations.campaign_id` | `campaigns.id` | many to one | ...and its saved chats |
| `conversation_messages.conversation_id` | `conversations.id` | many to one | Deleting a conversation deletes its messages |
| `lore_aliases.entry_id` | `lore_entries.id` | many to one | Deleting an entry deletes its aliases |
| `lore_entry_tags.entry_id` | `lore_entries.id` | many to many (with `tag_id`) | ...and its tag links |
| `lore_entry_tags.tag_id` | `tags.id` | many to many (with `entry_id`) | Deleting a tag removes it from every entry |
| `lore_links.from_entry` | `lore_entries.id` | many to one | Deleting an entry deletes the links in it |
| `lore_links.to_entry` | `lore_entries.id` | many to zero or one | Deleting an entry leaves the links to it, unresolved (`SET NULL`) |
| `lore_chunks.entry_id` | `lore_entries.id` | many to one | Deleting an entry deletes its chunks, and the trigger their keyword rows |
| `lore_vectors.chunk_id` | `lore_chunks.id` | zero or one to one, no foreign key | A virtual table can't hold a foreign key; the indexer removes vectors whose chunk is gone |

Every foreign key but `lore_links.to_entry` is `ON DELETE CASCADE`, so deleting a campaign removes everything in it in one statement and nothing is ever left pointing at a row that's gone. That only works because every connection turns foreign keys on (SQLite leaves them off by default).

## Design Choices

**One table for all lore, with a `source` column.** Vault notes, hand-written entries and recaps are the same kind of thing to everything that reads them. A `CHECK` limits `source` to the values in use (`manual` and `vault`), and another ties `vault_file` to vault entries: a vault entry always names its file, a manual one never does.

**Vault entries are keyed by their file.** The import upserts on (`campaign_id`, `vault_file`), so a note that changes keeps its entry and id, and an entry whose file is gone is deleted. Changing or clearing a campaign's vault deletes its vault entries. Two campaigns on the same vault each get their own copy. A hand-written entry with the same name as a vault note stays; the lore screens flag it.

**The import summary is saved; its details aren't.** The campaign keeps when the last import finished and its counts, so the vault panel can say "225 notes, imported yesterday" after a restart. The list of warnings and skipped files is rebuilt by the next import, so it isn't worth a table.

**Aliases and tags get tables; fields are JSON.** Aliases are looked up ("which entry is called Thorin?"), and so are tags (filtering, listing them for autocomplete), so both need indexes, which means rows. Fields are only ever shown with their entry and searched as text, so an ordered list stored on the entry is enough, and keeps their order without a position column. SQLite's JSON functions can still query them if that changes.

**Integer ids.** One user, one database file. Integers keep URLs short (`/campaigns/3/lore/41`) and tests readable. A globally unique id can be added as a column if sync or sharing ever needs one.

**Campaign and entry ids are never reused** (`AUTOINCREMENT`, migration 2; migration 3 rebuilds `lore_entries` again and carries its counter over). A plain `INTEGER PRIMARY KEY` gives a new row the highest id plus one, so deleting the newest campaign or entry let the next one take its id. An old link or an editor still open in another tab then reached a different row, and saving that editor overwrote an entry it never loaded. Live cards (migration 10 carries their counter over), Live days and saved chats (migration 9) never reuse ids either: a chat screen open on another device holds its conversation's id. Tags and the link tables keep plain keys: nothing outside the database holds their ids.

**Text timestamps in UTC.** `2026-12-04T14:03:22Z` is readable when inspecting the database, sorts correctly as text, and goes straight into JSON.

**Case-insensitive names with `COLLATE NOCASE`.** "Zaonus" and "zaonus" are the same campaign, and an alias can't be added twice in different case. SQLite's `NOCASE` folds only A–Z, so "Ælfric" and "ælfric" count as different; that's acceptable for names a person types.

**Validation in the API, with the database as a backstop.** Length limits and "not blank" are checked by the API, which answers with a message naming the field. The database's `CHECK` constraints (allowed types and sources, `dm_only` being 0 or 1, `fields` being a JSON list) catch bugs, not user mistakes.

**Indexes for the lookups that happen.** Entries are listed per campaign, grouped by type and sorted by name (`lore_entries_by_campaign`); vault entries are found by file (`lore_entries_vault_file`, which also keeps a file to one entry per campaign); aliases are looked up by text (`lore_aliases_by_alias`); entries are found by tag (`lore_entry_tags_by_tag`); links by their target (`lore_links_to_entry`); an entry's chunks in order (`lore_chunks_entry`); a campaign's chats by latest activity (`conversations_campaign`) and a chat's messages in order (`conversation_messages_conversation`).

## Where the Database Lives

One SQLite file, `loreiq.db`, in LoreIQ's data folder: the platform's app-data folder by default (on macOS, `~/Library/Application Support/LoreIQ`), or wherever `LOREIQ_DATA_DIR` points. All campaigns share it. Backups sit beside it in `backups/`.

## Connections

LoreIQ talks to SQLite with Python's built-in `sqlite3` module and plain SQL. Its search (FTS5 full-text search, and vector search with the `sqlite-vec` extension) is SQLite-specific SQL anyway, so an ORM wouldn't save much.

Every connection:

| Setting | Value | Why |
| --- | --- | --- |
| `foreign_keys` | on | Makes the cascades above work; SQLite's default is off |
| `journal_mode` | WAL (stored in the file) | Readers don't wait for writers, so a phone and a laptop can use LoreIQ at once |
| busy timeout | 5 seconds | A write waits for another write to finish instead of failing |
| transactions | explicit | A request's writes land together or not at all |
| `sqlite-vec` | loaded | The vector table needs it. Extension loading is switched off again right after, so SQL can't load anything else |

## Migrations and Backups

Each schema change is a numbered SQL file in `src/loreiq_core/migrations/` (`0001_campaigns_and_lore.sql`, then `0002_...`). SQLite keeps one number in the database file, `user_version`, which records the last migration applied.

When LoreIQ starts, it:

1. Creates the data folder and database if they don't exist.
2. Switches the file to WAL the first time.
3. Refuses to start, with a message, if the database is newer than the code (an older copy of LoreIQ opening a newer database).
4. **Backs up the database** to `backups/loreiq-v<old version>-<timestamp>.db` if it has a schema and migrations are pending.
5. Applies each pending migration in its own transaction, together with the new `user_version`. A migration that fails is rolled back completely and LoreIQ stops, leaving the database as it was.

Two LoreIQ processes starting at once (as the end-to-end tests do) are safe: each migration takes the write lock before checking the version, so the second process waits and then finds nothing to do.

**Changing the schema** means: a new numbered migration file, an updated `ERD.mmd`, the same diagram pasted into this file, and an updated explanation here, all in one pull request. The tests check that the diagram matches the database the migrations produce.

## What Comes Next

Planned, not built yet:

- **Chat history, the rest of Phase 5:** renaming and deleting chats and Live days.
- **Session log (v1.3):** sessions and their timestamped events, linked to the entries they mention; recaps saved as lore entries (`source = 'recap'`).
