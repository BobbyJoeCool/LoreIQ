# Changelog

All notable changes to LoreIQ are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and LoreIQ uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[1.0.0]: https://github.com/BobbyJoeCool/LoreIQ/releases/tag/v1.0.0
