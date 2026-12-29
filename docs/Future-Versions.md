# Future Versions

What comes after v1.0.0. v1.1.0 and v1.2.0 are released, and their sections below describe what was built. The later plans are agreed in outline. Details get settled when each version starts, and open questions are listed at the end of each section. The longer-term roadmap (v2–v4: session recording, NPC voices, scene art) is in the [README](../README.md#roadmap).

## Contents

- [v1.1.0 — Obsidian plugin (released)](#v110--obsidian-plugin-released)
- [v1.2.0 — Cloud model providers (released)](#v120--cloud-model-providers-released)
- [v1.3.0 — Session log and recaps](#v130--session-log-and-recaps)
- [v1.4.0 — A fuller chat history](#v140--a-fuller-chat-history)
- [Why this order](#why-this-order)

## v1.1.0 — Obsidian plugin (released)

Released 2026-12-15: see the [changelog](../CHANGELOG.md) and the [README](../README.md#the-obsidian-plugin) for what it does and how to install it.

**Goal:** use LoreIQ's Co-DM from inside Obsidian while prepping, beside the note that's open.

The plugin is a thin client for the LoreIQ server running on the same Mac. It never calls a model and never indexes the vault: retrieval, prompts, the CoDM pack's quick buttons and the DM-only rules all stay on the server, so the plugin and the web app always behave the same way.

```mermaid
flowchart LR
    subgraph Obsidian
        P[LoreIQ plugin<br/>chat panel, commands]
    end
    subgraph Mac
        S[LoreIQ server]
        O[Ollama]
        DB[(SQLite)]
    end
    V[(Obsidian vault)]
    P -- "HTTP, streamed replies" --> S
    S --> O
    S --> DB
    S -- "watches and reads notes" --> V
    P -- "inserts replies through Obsidian" --> V
```

### What v1.1.0 adds

- **A chat panel** in Obsidian's sidebar that continues the campaign's latest chat. Replies stream in, and each one lists the notes it drew on. Clicking a source opens that note. Chats are saved in LoreIQ's History with an Obsidian badge.
- **The open note as context:** a toggle, on by default and remembered, that puts the note being edited first in the lore the Co-DM sees.
- **Approved edits:** the Co-DM proposes a rewrite of the selection or the whole note (frontmatter included, up to 6,000 characters), shown as a diff with a checkbox per change. Only the ticked changes are applied, and never over a note that changed meanwhile. Asked for from a command or the chat panel's Edit note button.
- **Filling out a template:** the Co-DM fills a note's empty headings and fields from the template it came from, guided by a guide note per template, reviewed the same way.
- **Editor commands**, each bindable to a hotkey: ask about the selected text, continue writing at the cursor (about a paragraph), the quick buttons (NPC, Tavern, Rumor, Complication, Name, with the Prep model's fuller prompts) with the result inserted where the cursor is, and Stop writing. One undo removes what was inserted. Nothing runs while typing; every request starts from a command.
- **Finding the campaign:** the server matches the open vault to its campaign; a status bar item shows LoreIQ's state and what to do about it.

### How v1.1.0 fits the design

- The server stays read-only toward the vault. Anything the plugin writes goes through Obsidian's own API.
- The server allows requests from Obsidian's desktop app and nothing else new. It still listens only on the Mac unless LAN access is turned on.
- Desktop only. At the table, the phone uses LoreIQ's mobile Live screen.
- Groundwork is built into v1 so the plugin needs no server rework later: chat sources carry each note's path in the vault and requests name their mode (Prep or Live).
- New server routes for the plugin (finding a vault's campaign, Continue here, Suggest an edit, Fill out the template) answer only; none of them saves anything or writes to the vault.

### Settled for v1.1.0

- The plugin's code lives in this repository, in `obsidian/`, so it shares the API types and stream reader with the web app and one CI checks both.
- Chats from the plugin are saved in LoreIQ's History like any other, marked as coming from Obsidian.
- The Co-DM can propose an edit to the open note. It's shown as a diff and changes the note only when the DM accepts it, through Obsidian's own API.
- Installed from a GitHub release at first; Obsidian's community plugin directory may come later.
- Playwright can't drive Obsidian, so the plugin has unit tests in CI and a written manual check before each release.

Tracked in [#106](https://github.com/BobbyJoeCool/LoreIQ/issues/106).

## v1.2.0 — Cloud model providers (released)

Released 2026-12-29: see the [changelog](../CHANGELOG.md) and the [README](../README.md#hailiq-replies-from-hosted-models) for what it does and how to set it up.

**Goal:** let the DM choose where replies come from: the local Ollama model (still the default), or hosted models through [HailIQ](https://github.com/BobbyJoeCool/HailIQ), a self-hosted AI gateway that routes OpenAI-style requests to free tiers (Groq, OpenRouter, Gemini and others), moves to the next one when a tier runs out, and can use paid models when allowed. Useful when the Mac's own model is too slow for the table. Tracked in [#105](https://github.com/BobbyJoeCool/LoreIQ/issues/105).

### What v1.2.0 adds

- **A provider and model per mode,** building on v1's per-mode model settings. For example, Live could use HailIQ's `fast` alias for speed while Prep stays local.
- **A paid replies setting** for all HailIQ replies: free only (the default), free first (paid only when every free model fails), or paid. HailIQ's own per-app permission and monthly cap still apply.
- **A privacy setting** for HailIQ requests: `open` by default (any provider, including free ones that may keep or train on what's sent), or `no-train` (only providers whose terms say they don't train on API data).
- **Automatic fallback to Ollama** if HailIQ fails, has no model left to use, or sends no text within 10 seconds (Live) or 30 seconds (Prep). It happens without asking, with a small notice saying why. Once text is on screen, an error is shown instead of switching mid-reply.
- **Settings in the web app and the Obsidian plugin:** both show and change the same choices, saved on the LoreIQ server, and every reply in the plugin follows them.
- **A badge** on each reply, in the web app and the Obsidian plugin, showing which provider answered. The plugin's editor commands show a pop-up instead when Ollama stepped in.

### How v1.2.0 fits the design

- HailIQ speaks the OpenAI chat format, so one new client covers it. It plugs in behind the same interface the Ollama client uses; the routes don't change.
- **Nothing leaves the Mac unless the DM turns HailIQ on.** With no HailIQ URL and key set, LoreIQ behaves exactly as v1 does.
- **Embeddings stay local.** Vectors from different models can't be mixed, and switching would force re-embedding every note.
- LoreIQ holds only its own HailIQ app key, from the `.env` file or environment variables. Provider keys stay on the HailIQ server. The UI shows whether the key is set, never the key itself, and it never appears in logs.
- Turning HailIQ on for the first time asks for confirmation, saying in plain words what gets sent. DM-only notes are included, so hosted replies know the same lore as local ones.

## v1.3.0 — Session log and recaps

**Goal:** keep a running log during play, and turn it into a recap that becomes part of the campaign's lore.

### What v1.3.0 adds

- **A session log:** start a session, then add short timestamped lines as things happen, with fast entry from the Live screen so logging doesn't slow the table down. Lines can link to the lore entries they mention.
- **A recap draft** at the end of a session, shaped like the vault's Session Recap template. The DM edits it before anything is saved.
- **Recaps as lore:** a saved recap becomes a lore entry (`type = 'recap'`), so search, Prep and Live all draw on it like any other note.
- **Recaps saved into the vault** by the Obsidian plugin: a recap becomes a real note, written through Obsidian and never overwriting an existing file. LoreIQ's vault watcher then imports it like any other note.

### How v1.3.0 fits the design

- The server renders each recap as Markdown, so the web app's copy button and the Obsidian plugin produce the same note.
- The server stays read-only toward the vault; only the plugin writes, through Obsidian's own API.

### Still to decide for v1.3.0

- Whether the latest log lines feed into Live prompts, so the Co-DM knows what just happened at the table.
- How a recap reaches Obsidian from the web app: a copy-as-Markdown button, the plugin, or both.

## v1.4.0 — A fuller chat history

**Goal:** make the saved chats from v1 easy to find and pick up again.

v1 saves every conversation, titles it from the first prompt and lists it on a History screen, where older chats can be read but not continued. v1.4.0 builds on that.

### What v1.4.0 adds

- **Search** across a campaign's saved chats.
- **Folders** to group chats.
- **Continuing an older chat** where it left off.
- **Branching a new chat:** LoreIQ summarizes a long conversation and starts a fresh one from that summary, so a small model's context window doesn't fill up.

### Still to decide for v1.4.0

- Whether search covers titles only or the full text of every message.
- Whether a branched chat links back to the one it came from.
- Whether the Obsidian plugin's conversations are saved to the same history.

## Why this order

The plugin comes first because it needs no new model features: it works on v1's local setup. Cloud providers then plug in behind the server, so the plugin gets them with no change beyond showing the provider badge, and the DM-only rule for cloud prompts covers both clients from one place. Session logs and recaps come last: they build on the Live screen at the table and on the plugin for saving recaps into the vault, so both are in place first. The fuller chat history then builds on the saved chats v1 already keeps.
