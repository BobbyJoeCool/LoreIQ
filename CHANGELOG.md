# Changelog

All notable changes to LoreIQ are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and LoreIQ uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-29

Replies from hosted models, if you want them: each mode can use [HailIQ](https://github.com/BobbyJoeCool/HailIQ), a self-hosted AI gateway, with Ollama stepping in when it fails. It's off until you set it up and turn it on, and without it LoreIQ works as before.

### Added

- **Answered by**, for Live and Prep separately: Ollama on your computer (the default) or HailIQ, with the HailIQ alias each mode uses. Set HailIQ's address and key with `HAILIQ_BASE_URL` and `HAILIQ_KEY`.
- **Paid replies**, one choice for every HailIQ reply: free only (the default), free first, or paid.
- **Who may answer**, for privacy: any provider (the default), or only providers whose terms say they don't train on what's sent.
- A confirmation before HailIQ is turned on for the first time, saying what gets sent, DM-only notes included.
- Ollama steps in when HailIQ can't be reached, refuses, or sends no text within 10 seconds (Live) or 30 seconds (Prep). Once text has started, the error is shown instead.
- A badge on each chat reply and Live card, in History too, saying who wrote it, with the model's name on hover. If Ollama stepped in, a line beside it says why. Replies saved by earlier versions have no badge.
- Settings says whether HailIQ is set up and answering. LoreIQ never shows or logs the key.
- In the Obsidian plugin: the same choices and confirmation on its settings page, shared with LoreIQ's own Settings, and the same badge in the chat panel. The editor commands, Suggest an edit and Fill out the template say in a pop-up when Ollama stepped in.

### Changed

- With Prep on HailIQ, the chat no longer waits for Ollama while Ollama is off, and the plugin's status bar shows the campaign with ⚠.

Searching your lore still uses Ollama only, never HailIQ.

## [1.1.0] - 2026-12-15

The Obsidian plugin: the Co-DM beside your notes, talking only to the LoreIQ server on your Mac.

### Added

#### Obsidian plugin

- A desktop plugin for Obsidian 1.15 or later, installed from the GitHub release. It never calls a model or reads your vault for the Co-DM: the LoreIQ server does both, so the plugin and the web app answer alike.
- Finds the campaign that uses the open vault, and asks which when several do. A status bar item shows LoreIQ's state (ready, not running, Ollama off, no campaign) and explains it, with an **Open LoreIQ** button, when clicked. The server address is set and tested in the plugin's settings.
- A chat panel in the right sidebar that continues the campaign's latest chat, streams replies as Markdown, and names the notes each reply used, each a link that opens it, with **Why these notes**. Chats are saved in LoreIQ's History with an **Obsidian** badge.
- **Use the open note** sends the note you're looking at with each message, so the Co-DM puts it first. It's on by default and remembered.
- Editor commands, each bindable to a hotkey (nothing runs while you type):
  - **Ask about the selection** quotes the selection in the chat's message box.
  - **Continue here** writes about a paragraph at the cursor, carrying on from the text before it.
  - **Quick button: NPC, Tavern, Rumor, Complication, Name** write the button's ideas into the note, with the selection as their context, using the Prep model's fuller prompts. They don't add Live cards.
  - **Stop writing** stops a reply partway, keeping what arrived.
  - Text written into a note streams in as it arrives, and one undo removes it. A request that fails leaves the note as it was and says why.
- **Suggest an edit**: say what to change, and the Co-DM proposes a rewrite of the selection or the whole note (frontmatter included, up to 6,000 characters). Review it as a diff, untick any change you don't want, and accept or reject. Nothing is written unless you accept, and never over a note that changed in the meantime. The chat panel's **Edit note** button does the same with the text in its message box.
- **Fill out the template** (a command, and the chat panel's **Fill template** button): the Co-DM fills a note's empty headings and fields from the template it was made from, guided by a guide note per template in `Templates/Guides/`, and you review the result as a diff. The template is the one a `template:` frontmatter line names, else the one whose headings match, else the one you pick.

#### Server

- `POST /api/campaigns/{id}/continue`, `POST /api/campaigns/{id}/suggest-edit` and `POST /api/campaigns/{id}/fill-template` for the plugin, answered by the Prep model and saved nowhere. The server never writes to the vault.
- Chat, quick button and Prep requests can name the note open in Obsidian (`focus_file`), which goes first in the lore, and every source names its vault note (`vault_file`).
- Requests from Obsidian are allowed from this Mac only.
- Edition packs can add `continue`, `suggest-edit` and `fill-template` templates. The new `{note}` placeholder fills the text to edit, and `{guide}` and `{open}` fill the template's guide and the parts still open.

### Changed

- A quick button asked for in Prep mode now uses the button's fuller Prep prompt and the Prep persona, as a tap that starts a chat does. A quick button request can also ask not to be saved in the Live feed.

## [1.0.0] - 2026-12-09

The first release: a local, private AI co-DM that runs on your own computer with Ollama.

### Added

#### Campaigns

- Keep each world in its own campaign, with a name and a description the Co-DM reads.
- Switch campaigns from the header. LoreIQ opens the one you used last, and a first run walks you through naming your first campaign.
- Create, rename and delete campaigns from **All campaigns…**.
- Download a campaign as one JSON file (its lore, saved chats and Live days), and import it back as a new campaign.

#### Lore

- Write lore entries for NPCs, player characters, places, factions, items, gods, quests and more. Each has Markdown notes, aliases, tags, suggested fields for its type, and a **DM only** flag for secrets.
- Browse lore by type and tag, and search names, aliases and text as you type.
- Connect an Obsidian vault: every note becomes a lore entry, typed by its folder and tags, with infobox lines read as fields and `[[wikilinks]]` as links between entries.
- Changes saved in Obsidian are picked up within seconds while LoreIQ runs, and anything changed while it was off when it starts. **Re-scan** imports again by hand, and notes kept only in iCloud are downloaded as they're read.
- Vault notes open in Obsidian to edit, and each entry shows the entries that link to it.

#### Chat and Prep

- Chat with the Co-DM about your campaign. Before each reply, LoreIQ finds the lore that bears on your message (by name, keyword and meaning, plus the notes those link to) and gives it to the model.
- Each reply names the notes it used, each a link to its entry, and **Why these notes** says why each was picked.
- Prep actions for the work between sessions: **Consequences**, **Loose threads**, **Stress test**, **Generate** (an NPC, rumor, encounter or loot) and **Recap to prep**.
- Stop a reply partway; what arrived is kept.

#### Live

- One tap on **NPC**, **Tavern**, **Rumor**, **Complication** or **Name** gives three short options grounded in your lore, in a few seconds, on a small fast model.
- An optional line of context steers the next tap. **NPC** and **Name** suggest names the campaign doesn't use yet.
- The Live feed keeps every card until you clear it. **Again** asks once more, and **Expand** carries an option into the chat for more detail.
- Built for a phone behind the DM screen: buttons in thumb reach, and the screen stays on where the browser allows it.

#### History

- Every chat is saved and titled from its first message, alongside each day of Live play.
- Read any chat back with its sources, continue the latest, or start a new one. Rename and delete chats on the Mac.

#### Phone access

- Turn on LAN access and pair a phone by scanning a QR code on the Mac. It stays paired until you unpair all devices.
- A paired phone can use Live, the chat and the lore. Settings, pairing, deleting and the vault folder stay with the Mac, and an unpaired device sees only how to pair.

#### Models and Ollama

- Pick each mode's model from the ones Ollama has installed, and how long each stays loaded. Opening Live loads its model ahead of the first tap, and Settings warns when the two models may not fit in memory together.
- Start Ollama from LoreIQ on a Mac, from the Mac or a paired phone, and stop the Ollama LoreIQ started from Settings. A macOS Shortcut script turns Ollama on and off without opening LoreIQ.
- When Ollama is down or a model is missing, LoreIQ says so with the command that fixes it, keeps what you type, and frees Send once Ollama answers.

#### Privacy and setup

- Everything runs locally: no accounts, no API keys, and your notes never leave your computer.
- The web UI is an installable app (PWA).
- Set up with `npm run setup` and start with `npm start`. Settings can also come from `LOREIQ_*` environment variables or a `.env` file.
- The persona, prompts, quick buttons and lore types come from an edition pack (CoDM by default).
- A prompt eval set measures prompt and model changes on the real model.

[1.2.0]: https://github.com/BobbyJoeCool/LoreIQ/releases/tag/v1.2.0
[1.1.0]: https://github.com/BobbyJoeCool/LoreIQ/releases/tag/v1.1.0
[1.0.0]: https://github.com/BobbyJoeCool/LoreIQ/releases/tag/v1.0.0
