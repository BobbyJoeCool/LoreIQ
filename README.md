# LoreIQ

Local, private AI co-DM for tabletop RPGs. Reads your Obsidian campaign notes and gives instant NPCs, hooks, and session recaps. Runs fully offline with Ollama.

> **Demo:** screenshots and short GIFs of the main screens go here at v1.0.0.

**Status:** in development. v1 is being built in phases, tracked in [GitHub Issues](https://github.com/BobbyJoeCool/LoreIQ/issues).

## What it does

LoreIQ sits beside the Dungeon Master, not in their chair. The DM keeps the rules, the dice and the final say. LoreIQ supplies fast ideas grounded in the campaign's own lore:

- **At the table (Live mode):** one tap for an NPC, a tavern, a rumor, a complication or a name. Three short options in a few seconds, from a phone behind the DM screen.
- **Between sessions (Prep mode):** consequences of what the party did, loose threads they never followed up, and ways the next session's plan could go sideways.
- **Knows your world:** points at your Obsidian vault and reads your notes, infoboxes and `[[wikilinks]]`, so suggestions fit your setting instead of generic fantasy.
- **Session recaps:** turns a session log into a recap that becomes part of the campaign's lore.
- **System-agnostic:** it never touches rules, so it works for D&D, Pathfinder or any other system.
- **Private and free:** everything runs locally. No subscriptions, no API keys, and your notes never leave your computer.

## Roadmap

| Version | Headline |
| --- | --- |
| v1 | CoDM core: campaigns, Obsidian import, lore search, Prep and Live modes, session recaps |
| v2 | Session recorder: record a session, get a transcript, DM and player-safe recaps, and auto-tracked NPCs, places and items |
| v3 | NPC voices: type a line and hear it in that NPC's voice; narrated recaps |
| v4 | Scene art and NPC portraits; write-back to the Obsidian vault |

## Tech stack

- **UI:** React, Vite, TypeScript (installable PWA)
- **Core:** Python, FastAPI
- **Models:** Ollama (local LLMs and embeddings)
- **Storage:** SQLite with sqlite-vec for vector search
- **Tests:** pytest, Vitest, Playwright

## Requirements

- An Apple Silicon Mac with 16 GB of memory or more (24 GB recommended), or a PC with a recent NVIDIA GPU
- [Ollama](https://ollama.com)
- Python 3.12+ and Node.js 22+
- About 10 GB of free disk space for models

## Getting started

Setup instructions arrive with Phase 1, when the first runnable version lands.
