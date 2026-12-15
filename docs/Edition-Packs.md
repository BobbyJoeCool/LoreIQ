# Edition Packs

LoreIQ's core holds no game content. The words it uses come from an **edition pack**: the personas the Co-DM speaks with, the quick buttons and Prep actions and the prompt templates behind them, the labels and suggested fields of each lore type, and how an Obsidian vault's folders and tags map to those types. Swapping the pack changes what LoreIQ says and suggests without touching the core.

The CoDM pack, in [`src/loreiq_core/packs/codm/`](../src/loreiq_core/packs/codm/), is the default and the example used below.

## Contents

- [What a pack is](#what-a-pack-is)
- [pack.json](#packjson)
- [Personas](#personas)
- [Templates](#templates)
- [Quick buttons](#quick-buttons)
- [Recommended models](#recommended-models)
- [Lore types](#lore-types)
- [Vault mapping](#vault-mapping)
- [Installing and choosing a pack](#installing-and-choosing-a-pack)
- [Checks at startup](#checks-at-startup)
- [What comes later](#what-comes-later)

## What a pack is

A pack is a folder of plain files. Writing one needs no Python beyond a one-line package marker:

```text
codm/
├── __init__.py          # makes the folder importable; nothing else
├── pack.json            # what the pack is and where its parts live
├── personas/
│   ├── prep.md          # the Co-DM's persona for Prep mode (the chat)
│   └── live.md          # its persona for Live mode (the quick buttons)
├── templates/
│   ├── npc.md           # one prompt per quick button, for the Live screen
│   ├── npc-prep.md      # its fuller version, for starting a chat
│   └── ...
├── lore_types.json      # labels, order and suggested fields
└── vault.json           # how vault folders and tags become lore types
```

## pack.json

```json
{
  "id": "codm",
  "name": "CoDM",
  "version": "1.0.0",
  "description": "The Co-DM: fast, lore-grounded ideas for the Dungeon Master...",
  "personas": { "prep": "personas/prep.md", "live": "personas/live.md" },
  "templates": {
    "npc": "templates/npc.md",
    "npc-prep": "templates/npc-prep.md",
    "tavern": "templates/tavern.md"
  },
  "quick_buttons": [
    { "id": "npc", "label": "NPC", "icon": "🧑", "template": "npc", "prep_template": "npc-prep" },
    { "id": "tavern", "label": "Tavern", "icon": "🍺", "template": "tavern" }
  ],
  "models": { "live": ["phi4-mini"], "prep": ["gemma3:12b"] },
  "lore_types": "lore_types.json",
  "vault": "vault.json"
}
```

| Key | Required | What it holds |
| --- | --- | --- |
| `id` | yes | The pack's id. Must match the name it's installed under. |
| `name` | yes | The name shown to the DM. |
| `version` | yes | The pack's own version. |
| `description` | no | One or two sentences about the pack. |
| `personas` | yes | Mode to file: the persona for each mode. |
| `templates` | no | Template name to file. |
| `quick_buttons` | no | The quick buttons, in the order shown. |
| `prep_actions` | no | The empty chat's Prep actions, in the order shown. |
| `models` | no | Mode to a list of recommended Ollama models. |
| `lore_types` | yes | The lore types file. |
| `vault` | yes | The vault mapping file. |

Every file path is relative to the pack folder and must stay inside it.

## Personas

A persona is Markdown that opens every conversation as the system message: who the Co-DM is, what it does and what it never does. LoreIQ adds the campaign's name and the lore it found after it.

There is one persona per mode, and both are required: `prep` for the chat screen, where depth matters, and `live` for the quick buttons at the table, where speed matters. The CoDM pack's Live persona asks for exactly three numbered options of one or two sentences, with no introduction, and has the model mark anything it invents with "(new)".

## Templates

A template is a Markdown prompt with placeholders that LoreIQ fills in:

| Placeholder | Filled with |
| --- | --- |
| `{campaign}` | The campaign's name |
| `{lore}` | The lore entries found for the request |
| `{input}` | The DM's one-line context, such as "in the docks", or `nothing` when they gave none |
| `{choice}` | A Prep action's choice, such as "Encounter" (only in a Prep action's template) |
| `{names}` | The names the campaign already uses: its lore entries' names, then their aliases, up to 200 and an eighth of the mode's context window (at most 1,000 tokens), or `(none yet)` (only in a quick button's template, so it can ask for new names) |
| `{note}` | The text the DM asked to have edited: a whole note, frontmatter included, or their selection, up to 8,000 characters (only in the `suggest-edit` template) |

A quick button's template is the DM's message; the persona (Live's on the Live screen, Prep's at the start of a chat), the campaign and the lore go in the system message, as in the chat. A template that uses `{lore}` gets the lore in its own text instead. The CoDM pack's templates use only `{input}`, and `{names}` in the NPC and Name buttons' templates, which tell the model each name it suggests must be new to the campaign.

A template named `title`, if the pack has one, writes the titles of saved chats: after a new chat's first reply, LoreIQ fills its `{input}` with that first exchange ("The DM asked: … The Co-DM answered: …") and sends it to the Prep model on its own, with no persona. The answer's first line becomes the chat's title, without quotes or ending punctuation. A pack without a `title` template leaves each chat titled by its first message, shortened. The CoDM pack's asks for 3 to 6 words in sentence case.

A template named `continue`, if the pack has one, powers the Obsidian plugin's **Continue here**: its `{input}` gets the note's text before the DM's cursor (up to 2,000 characters), and the Prep model answers under the Prep persona, with the lore found from that text (the open note first) in the system message, or wherever the template places `{lore}`. The reply goes into the note at the cursor and is saved nowhere else. A pack without a `continue` template doesn't offer it. The CoDM pack's asks for about a paragraph in the note's own voice and format.

A template named `suggest-edit`, if the pack has one, powers the Obsidian plugin's **Suggest an edit**: `{note}` gets the text to edit (the whole note or the DM's selection) and `{input}` what the DM wants changed. The Prep model answers under the Prep persona, with the lore found from both in the system message (or wherever the template places `{lore}`), and its reply should be the full rewritten text and nothing else. LoreIQ never writes it to the vault: the plugin shows the DM a diff, and only the changes they tick are applied, through Obsidian. A pack without a `suggest-edit` template doesn't offer it. Only this template may use `{note}`.

Any other name in braces stops the pack from loading. So do positional (`{}`, `{0}`) and formatted (`{lore:>10}`) placeholders. Write `{{` and `}}` for a literal brace. Templates hold text, not logic: there are no conditions or loops.

## Quick buttons

Each quick button is one tap on the Live screen: LoreIQ sends the button's template, with the DM's optional context, and shows the reply as a card in the campaign's Live feed.

The same buttons also show on the Chat screen while a chat is empty, as a quick way into Prep. There a tap starts the chat with the button's `prep_template`, answered by the Prep model under the Prep persona, and whatever the DM has typed in the message box goes with it as the context. The chat shows the tap by its icon, label and context ("🧑 NPC — a dwarf smith"), while the saved chat keeps the full request, so later turns send the model exactly what it saw. A button without a `prep_template` sends its Live template in the chat too. The Obsidian plugin's quick button commands work the same way (the `prep_template`, the Prep model and persona), and insert the reply into the note instead of the Live feed.

| Key | Required | What it holds |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits and hyphens. Used in the API path and saved on each card. |
| `label` | yes | The button's text, up to 24 characters. |
| `icon` | no | An emoji shown before the label. |
| `template` | yes | The name of one of the pack's templates, sent on the Live screen. |
| `prep_template` | no | The template sent when the button starts a chat: a fuller version for Prep. Defaults to `template`. |

The lore for a tap is found from the button's label and the DM's context ("NPC in Brinemoor"). A saved card keeps its button's id; if a later pack drops that button, the card still shows, under the id.

The CoDM pack has five: NPC, Tavern, Rumor, Complication and Name. Each has a Prep template asking for a short paragraph per option: an NPC also gets how they look or sound, a secret and a hook into the campaign; a rumor, who spreads it, how much is true and where it leads.

## Prep actions

Prep actions sit under the quick buttons on an empty chat, for the work between sessions. Each opens a small form, or starts at once when it has nothing to ask. The DM's answers fill its template, which starts the chat under the Prep persona, and the chat shows the action by its icon, label and answer ("🎲 Consequences — they burned the warehouse").

| Key | Required | What it holds |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits and hyphens. |
| `label` | yes | The action's text, up to 24 characters. |
| `icon` | no | An emoji shown before the label. |
| `template` | yes | The name of one of the pack's templates. |
| `lore` | yes | How its lore is gathered: `search`, `recaps` or `recap` (below). |
| `input` | no | The text it asks for: `label` (up to 60 characters), `placeholder`, and `required` (default true). Its answer fills `{input}`, up to 1000 characters. |
| `choices` | no | Up to 8 options, one of which the DM picks; it fills `{choice}`. |

`lore` decides what the model is given:

- `search` finds lore from the DM's answer (and choice), as the chat does from a message.
- `recaps` reads the campaign's session recaps (lore entries of type `recap`): the newest that fit beside the prompt, oldest first. When even the newest doesn't fit whole, it goes in part, alone.
- `recap` reads one recap the DM picks, the latest by default.

Recaps are ordered by name, with numbers compared as numbers, so "Session 2" comes before "Session 10". An action that reads recaps waits until the campaign has one.

LoreIQ checks each action against its template when the pack loads: an action has an `input` exactly when its template uses `{input}`, and `choices` exactly when it uses `{choice}`. A `search` action needs one or the other to search with, and the recap actions take no `input`.

The CoDM pack has five: Consequences ("What did the party do?"), Loose threads (reads recaps), Stress test ("What will the party try?"), Generate (NPC, Rumor, Encounter or Loot, with an optional hint) and Recap to prep (one recap into a draft outline for the next session).

## Recommended models

`models` names, for each mode, the Ollama models the pack's prompts were tuned on, best first. The Settings screen marks an installed model the pack recommends for a mode with "recommended". It's advice only: the DM can pick any installed model, and LoreIQ's defaults come from its own settings, not the pack.

The CoDM pack recommends `phi4-mini` for Live, chosen by running the Live eval cases on four 3–4B models, and `gemma3:12b` for Prep.

## Lore types

LoreIQ has ten lore types, fixed by its database: `npc`, `pc`, `location`, `faction`, `item`, `deity`, `quest`, `recap`, `lore` and `other`. A pack labels each one, decides their display order and suggests fields for the lore editor:

```json
{
  "types": [
    { "type": "npc", "label": "NPC", "suggested_fields": ["Race", "Gender", "Occupation"] },
    { "type": "pc", "label": "Player character", "suggested_fields": ["Race", "Class"] }
  ]
}
```

Every type must appear exactly once. A pack can't add types of its own.

## Vault mapping

`vault.json` tells the vault reader what to skip and how to type each note:

| Key | What it does |
| --- | --- |
| `skip_folders` | Top-level folders never read (names or globs, such as `*Indexes`). |
| `max_note_bytes` | Notes larger than this are skipped. |
| `plugin_blocks` | Code block languages removed before indexing (Obsidian plugin output). |
| `infobox_callouts` | Callout types whose `**Field:** value` lines become fields. |
| `folder_types` | Folder path to lore type; the deepest matching folder wins. Notes in no listed folder are `other`. |
| `dm_only_folders` | Folders whose notes are DM-only. |
| `tag_types` | Tag to lore type; a matching tag overrides the folder's type. |
| `dm_only_tags` | Tags that make a note DM-only. |

Every lore type named here must be one of the ten.

## Installing and choosing a pack

LoreIQ finds packs through the `loreiq.packs` Python entry point group. Each entry names the package that holds a pack folder. The CoDM pack registers itself in LoreIQ's own `pyproject.toml`:

```toml
[project.entry-points."loreiq.packs"]
codm = "loreiq_core.packs.codm"
```

A pack shipped as its own Python package declares the same table in its own `pyproject.toml`, and installing that package next to LoreIQ makes the pack available.

The `LOREIQ_PACK` setting (in `.env` or the environment) picks the active pack by id. It defaults to `codm`. The web app reads the active pack from `GET /api/pack`.

Switching packs on an existing campaign is safe. The next vault import applies the new pack's vault rules to every note, including notes whose files haven't changed. When LoreIQ starts, it also rebuilds the search chunks of every entry, hand-written ones included, if the new pack's labels or rules change how they're built. Chunks whose text stays the same keep their embeddings.

## Checks at startup

LoreIQ loads and checks the whole pack when it starts. Any problem stops it with a message naming the pack and the file, rather than failing in the middle of a session. Problems it catches:

- a missing pack, or a missing or unreadable `pack.json`
- a missing required entry, or a file that doesn't exist
- no `prep` or `live` persona, or a persona for an unknown mode
- an unknown placeholder in a template
- a quick button that's malformed, listed twice, or names a template (or Prep template) the pack doesn't have
- a Prep action whose template uses `{names}`
- `models` naming an unknown mode, or a list that isn't model names, or names one twice
- a lore type that's missing, repeated or unknown
- a vault mapping that names an unknown type or lacks a rule

## What comes later

The interface grows as LoreIQ uses more of it. Each part below is added, and checked the same way, when the feature that reads it is built:

- **Theme:** colors and a name for the web app.
