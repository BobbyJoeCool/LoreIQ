# Edition Packs

LoreIQ's core holds no game content. The words it uses come from an **edition pack**: the persona the Co-DM speaks with, the prompt templates behind its buttons, the labels and suggested fields of each lore type, and how an Obsidian vault's folders and tags map to those types. Swapping the pack changes what LoreIQ says and suggests without touching the core.

The CoDM pack, in [`src/loreiq_core/packs/codm/`](../src/loreiq_core/packs/codm/), is the default and the example used below.

## Contents

- [What a pack is](#what-a-pack-is)
- [pack.json](#packjson)
- [Personas](#personas)
- [Templates](#templates)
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
│   └── prep.md          # the Co-DM's persona for Prep mode (the chat)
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
  "personas": { "prep": "personas/prep.md" },
  "templates": {},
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
| `lore_types` | yes | The lore types file. |
| `vault` | yes | The vault mapping file. |

Every file path is relative to the pack folder and must stay inside it.

## Personas

A persona is Markdown that opens every conversation as the system message: who the Co-DM is, what it does and what it never does. LoreIQ adds the campaign's name and the lore it found after it.

There is one persona per mode. `prep` (the chat screen, where depth matters) is required. `live` (the table, where speed matters) is optional for now and becomes required when Live mode's quick buttons arrive.

## Templates

A template is a Markdown prompt with placeholders that LoreIQ fills in:

| Placeholder | Filled with |
| --- | --- |
| `{campaign}` | The campaign's name |
| `{lore}` | The lore entries found for the request |
| `{input}` | The DM's own words, such as "in the docks" |

Any other name in braces stops the pack from loading. So do positional (`{}`, `{0}`) and formatted (`{lore:>10}`) placeholders. Write `{{` and `}}` for a literal brace. Templates hold text, not logic: there are no conditions or loops.

The CoDM pack has no templates yet. Live mode's quick buttons (NPC, Tavern, Rumor, Complication, Name) are its first.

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
- no `prep` persona, or a persona for an unknown mode
- an unknown placeholder in a template
- a lore type that's missing, repeated or unknown
- a vault mapping that names an unknown type or lacks a rule

## What comes later

The interface grows as LoreIQ uses more of it. Each part below is added, and checked the same way, when the feature that reads it is built:

- **Quick buttons:** each button's label, icon and template, for Live mode.
- **Model profiles:** the models a pack recommends for each mode, and their context sizes.
- **Theme:** colors and a name for the web app.
