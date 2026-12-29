# LoreIQ

Local, private AI co-DM for tabletop RPGs. Reads your Obsidian campaign notes and gives instant NPCs, hooks, and session recaps. Runs fully offline with Ollama, with replies from hosted models as an option you turn on.

![The Chat tab: a reply about the campaign's lore, with the notes it used listed underneath](docs/media/screen-chat.webp)

**Status:** v1.2.0. See the [changelog](CHANGELOG.md) for what's in each release, and [GitHub Issues](https://github.com/BobbyJoeCool/LoreIQ/issues) for what's being worked on.

## See it in action

<table>
  <tr>
    <td width="30%" valign="top">
      <img src="docs/media/flow-live-phone.webp" alt="On a phone, a tap on NPC gives three short NPC ideas from the campaign's lore">
      <p><b>Live at the table.</b> One tap on a phone, three options in seconds.</p>
    </td>
    <td valign="top">
      <img src="docs/media/flow-chat.webp" alt="A question in the chat streams a reply, then lists the notes it used">
      <p><b>Chat with sources.</b> The reply streams in, then names the notes it drew on.</p>
      <img src="docs/media/flow-prep.webp" alt="The Consequences Prep action turns what the party did into fallout for the next session">
      <p><b>Prep actions.</b> Consequences, loose threads, stress tests and more, between sessions.</p>
    </td>
  </tr>
</table>

### Screens

| | |
| --- | --- |
| ![The Live tab on a desktop: the feed of cards above the quick buttons](docs/media/screen-live-desktop.webp) **Live:** the quick buttons and their feed | ![A new chat offering the quick buttons and the Prep actions](docs/media/screen-prep.webp) **Prep:** a new chat's quick start and Prep actions |
| ![The Lore tab: entries with filters, search and the Obsidian vault panel](docs/media/screen-lore.webp) **Lore:** entries, search and the vault | ![A lore entry: its fields, notes and the entries that link to it](docs/media/screen-lore-entry.webp) **A lore entry:** fields, notes and links |
| ![The History tab: saved chats and Live days, newest first](docs/media/screen-history.webp) **History:** every chat and Live day | ![Settings: who answers in each mode, its model and keep-alive](docs/media/screen-settings.webp) **Settings:** who answers in each mode, models, Ollama and phone access |
| ![All campaigns: each campaign with its description and lore count](docs/media/screen-campaigns.webp) **Campaigns:** create, switch, back up | <img src="docs/media/screen-live-phone.webp" width="45%" alt="The Live tab on a phone, buttons in thumb reach"> **Live on a phone** |

## What it does

LoreIQ sits beside the Dungeon Master, not in their chair. The DM keeps the rules, the dice and the final say. LoreIQ supplies fast ideas grounded in the campaign's own lore:

- **At the table (Live mode):** one tap for an NPC, a tavern, a rumor, a complication or a name. Three short options in a few seconds, from a phone behind the DM screen.
- **Between sessions (Prep mode):** consequences of what the party did, loose threads they never followed up, and ways the next session's plan could go sideways.
- **Knows your world:** points at your Obsidian vault and reads your notes, infoboxes and `[[wikilinks]]`, so suggestions fit your setting instead of generic fantasy.
- **Chat history:** every conversation is saved with a short title, so past prep is there to look back on.
- **In Obsidian:** a plugin puts the Co-DM beside your notes: chat about the open note, continue a paragraph or drop quick-button ideas in at the cursor, and approve suggested edits change by change.
- **Session recaps (coming in v1.3):** turns a session log into a recap that becomes part of the campaign's lore.
- **System-agnostic:** it never touches rules, so it works for D&D, Pathfinder or any other system.
- **Private and free by default:** everything runs locally with Ollama. No subscriptions, no API keys, and your notes stay on your computer unless you turn on HailIQ or run Ollama on another machine.
- **Hosted models if you want them:** each mode can get its replies through [HailIQ](#hailiq-replies-from-hosted-models), a self-hosted AI gateway, with Ollama stepping in when it fails. Free models only, unless you allow paid ones.

## Roadmap

| Version | Headline |
| --- | --- |
| v1 | CoDM core: campaigns, Obsidian import, lore search, Prep and Live modes, chat history, phone access on home Wi-Fi |
| v2 | Session recorder: record a session, get a transcript, DM and player-safe recaps, and auto-tracked NPCs, places and items |
| v3 | NPC voices: type a line and hear it in that NPC's voice; narrated recaps |
| v4 | Scene art and NPC portraits; write-back to the Obsidian vault |

Before v2, smaller releases add to v1: the Obsidian plugin (v1.1.0, released), optional replies from hosted models with a local fallback (v1.2.0, released), then a session log that turns into recaps (v1.3.0), and a fuller chat history with search, folders and continuing past chats (v1.4.0). See [Future Versions](docs/Future-Versions.md).

## Tech stack

- **UI:** React, Vite, TypeScript (installable PWA)
- **Core:** Python, FastAPI
- **Models:** Ollama (local LLMs and embeddings), and optionally hosted models through [HailIQ](https://github.com/BobbyJoeCool/HailIQ)
- **Storage:** SQLite with sqlite-vec for vector search (see the [database design](docs/ERD.md))
- **Tests:** pytest, Vitest, Playwright

## Design docs

- [Database design](docs/ERD.md): the entity-relationship diagram, every table and relationship, and why the schema is shaped the way it is.
- [Edition packs](docs/Edition-Packs.md): how LoreIQ's persona, prompts and lore types are supplied by a pack, and the format of one.

## Requirements

- An Apple Silicon Mac with 16 GB of memory or more (24 GB recommended), or a PC with a recent NVIDIA GPU
- [Ollama](https://ollama.com)
- [uv](https://docs.astral.sh/uv/) (it installs Python 3.12+ for you) and Node.js 22+
- About 10 GB of free disk space for models

## Getting started

1. Install [Ollama](https://ollama.com), open it, and pull the models: one for Prep (the chat), a small fast one for Live (the quick buttons), and the embedding model that searches your lore:

   ```bash
   ollama pull gemma3:12b
   ollama pull phi4-mini
   ollama pull embeddinggemma
   ```

2. Clone the repo and install everything:

   ```bash
   git clone https://github.com/BobbyJoeCool/LoreIQ.git
   cd LoreIQ
   npm run setup
   ```

3. Start LoreIQ:

   ```bash
   npm start
   ```

   This builds the web UI and starts LoreIQ at <http://127.0.0.1:8000>. Once the UI is built, `uv run loreiq` starts it without rebuilding.

4. Name your first campaign. Everything in LoreIQ belongs to a campaign; the switcher in the header moves between them, and **All campaigns…** is where you create, rename and delete them. LoreIQ opens the campaign you used last.

5. Add your world's lore under the campaign's **Lore** tab: NPCs, player characters, places, factions, items, gods, quests and more. Each entry has Markdown notes, aliases, tags, a few suggested fields for its type (race and occupation for an NPC, region for a place) and a **DM only** flag for secrets.

6. Connect your Obsidian vault from the panel at the top of the **Lore** tab: paste the vault folder's path (in Finder, right-click the folder, hold Option, and choose **Copy as Pathname**). LoreIQ imports every note as a lore entry, typing it by its folder and tags, and reads infobox lines (`**Race:** Dwarf`) as fields. Vault entries are read-only in LoreIQ, with **Open in Obsidian** to edit them. While LoreIQ runs it watches the vault, so a note you save, rename or delete in Obsidian is picked up within a few seconds (and anything changed while it was off, when it starts); **Re-scan** imports again by hand. Notes iCloud keeps only in the cloud are downloaded as they're read. The vault can only be connected from the Mac that runs LoreIQ. A vault in iCloud Drive, where Obsidian keeps its vaults on a Mac, needs macOS to let the app you start LoreIQ from (such as Terminal) read it: allow it under **System Settings › Privacy & Security › Files and Folders** (or **Full Disk Access**), then restart LoreIQ.

7. Chat with your Co-DM on the **Chat** tab. Before each reply, LoreIQ finds the lore that bears on your message (entries you name, keyword and meaning matches, and the notes those link to) and gives it to the model. Under the reply, **Used:** names the notes it was given, each a link to the entry, and **Why these notes** says why each was picked. A new chat also offers the quick buttons (below) as a fast start: a tap asks for fuller ideas than at the table, and anything typed in the box first goes with it as context. Under them are the **Prep actions** for the work between sessions: **Consequences** of what the party did, **Loose threads** from your session recaps, a **Stress test** of what the party will try, **Generate** an NPC, rumor, encounter or loot, and **Recap to prep**, which turns a recap into a draft outline for the next session.

8. At the table, open the **Live** tab: one tap on **NPC**, **Tavern**, **Rumor**, **Complication** or **Name** gives three short options grounded in your lore, and an optional line of context ("in Brinemoor", "a dwarf") steers the next tap. **NPC** and **Name** suggest names the campaign doesn't use yet. Results stay in the campaign's Live feed until you clear it, newest at the bottom just above the buttons; **Again** asks once more, and **Expand** on an option carries it into the chat for more detail. On a phone the buttons sit at the bottom of the screen in thumb reach (or in a column on the left with the phone on its side), and the screen stays on where the browser allows it (HTTPS, or the Mac itself).

9. Every chat is saved. The **History** tab lists them newest first, each titled by the model from its first message, along with each day of Live play. Open one to read it back, sources and all; the latest chat continues on the Chat tab, and **New chat** starts another. On the Mac, **Rename** and **Delete** sit beside each title.

10. **Settings** (in the header) picks each mode's model from the ones Ollama has installed, and how long each stays loaded after use. Live runs a small model so answers come in seconds, kept loaded for 30 minutes by default, and opening the Live screen loads it ahead of the first tap. The screen warns when the two models may not fit in memory together. With [HailIQ](#hailiq-replies-from-hosted-models) set up, each mode can use it instead.

11. To use Live from a phone at the table, start LoreIQ with LAN access on, then pair the phone:

    ```bash
    uv run loreiq --lan
    ```

    On the Mac, open **Settings**: under **Phone access** are two QR codes, one for the Mac's IP address (works on every phone) and one for its `.local` name (keeps working when the router gives the Mac a new address, though some Android phones can't open it). Scan one with the phone's camera, on the same Wi-Fi as the Mac; it opens LoreIQ and pairs the phone at that address, which stays paired from then on. **Unpair all devices** cuts off every paired phone (they scan a new code to pair again). macOS may ask whether Python may accept incoming connections the first time: allow it, or the phone can't connect.

    A paired phone can use Live, the chat and the lore, and see the settings. Changing settings, pairing, deleting a campaign, renaming or deleting saved chats and setting the vault folder stay with the Mac. A device that hasn't paired sees only how to pair, and LoreIQ refuses changes started by any other website. LAN access is plain HTTP on your home network, so a phone's browser won't keep its screen on; what the phone sends stays on your Wi-Fi, unless a mode's replies come from HailIQ.

If Ollama isn't running or a mode's model isn't installed, the app says so, with the command that fixes it. While Ollama is down, the chat keeps what you type but holds Send, the quick buttons and the Prep actions, and frees them once Ollama answers. With Prep on HailIQ, the chat doesn't wait for Ollama.

LoreIQ won't start when its port is taken, for example by a LoreIQ already running: stop the other one first, so the Mac and a phone reach the same server.

### Starting and stopping Ollama

On a Mac, LoreIQ can start Ollama for you. When the chat says it can't reach Ollama, or a Live tap does, press **Start Ollama**. This works from a paired phone too. LoreIQ runs `ollama serve` itself, finding it on your `PATH`, in Homebrew's folders or inside the Ollama app, and that Ollama quits when LoreIQ does. **Settings** shows whether Ollama is running and whether LoreIQ started it. On the Mac, it offers **Stop Ollama** for an Ollama LoreIQ started. An Ollama started any other way (the Ollama app, `brew services`, a terminal) is left alone: stop it where you started it. The buttons don't appear when `LOREIQ_OLLAMA_URL` points at another machine, or on other systems, where you start Ollama yourself.

To turn Ollama on and off without opening LoreIQ, make a macOS Shortcut from `scripts/toggle-ollama.sh`:

1. Open **Shortcuts** and make a new shortcut named **Toggle Ollama**.
2. Add a **Run Shell Script** action. Set **Shell** to `sh` and replace its text with the full path to the script, for example `/Users/you/LoreIQ/scripts/toggle-ollama.sh`.
3. Optionally, add **Show Notification** after it with the shell script's result, so you see what happened.
4. In the shortcut's details, turn on **Pin in Menu Bar**, or add a keyboard shortcut.

Each run starts Ollama if it's stopped and stops it if it's running. While LoreIQ is open, the script asks LoreIQ to do it, so Settings can still stop that Ollama later. Without LoreIQ, it runs `ollama serve` in the background, and the next run stops it. It also stops a `brew services` Ollama or quits the Ollama app, when Ollama is on its usual port (11434). It only acts on the Ollama at `LOREIQ_OLLAMA_URL`, which must be on this Mac. The first run may ask for permission to run scripts: allow it under **Shortcuts › Settings › Advanced**. If LoreIQ runs on another port, or Ollama somewhere else on this Mac, set `LOREIQ_PORT` or `LOREIQ_OLLAMA_URL` at the start of the action's text, for example `LOREIQ_PORT=8100 /Users/you/LoreIQ/scripts/toggle-ollama.sh`.

### HailIQ: replies from hosted models

Ollama on your own computer writes every reply unless you choose otherwise. If its models are too slow for the table, LoreIQ can get replies through [HailIQ](https://github.com/BobbyJoeCool/HailIQ), a self-hosted AI gateway. HailIQ picks a hosted model, moves to the next one when a free tier runs out, and keeps the providers' keys on its own server, so LoreIQ holds only its own HailIQ key.

To set it up:

1. Run HailIQ and add an app for LoreIQ in its dashboard, which gives you a key. To use paid models, allow paid use for that app there; setting it a monthly cap is a good idea.
2. Put HailIQ's address (ending in `/v1`) and the key in `.env`, then restart LoreIQ:

   ```bash
   HAILIQ_BASE_URL=https://your-hailiq-server/v1
   HAILIQ_KEY=your-key
   ```

   Use plain `http://` only when HailIQ runs on this computer or is reached through an encrypted tunnel such as a VPN. Otherwise the key and your notes cross the network unencrypted.

3. In **Settings** on the Mac, or in the Obsidian plugin's settings, set **Answered by** to HailIQ for Live, Prep or both, and pick the HailIQ alias each uses (`fast` for Live and `smart` for Prep to start with).

![Settings with HailIQ set up and answering, with the paid replies and privacy choices](docs/media/screen-settings-hailiq.webp)

**What leaves your computer.** With a mode on HailIQ, each of its requests sends your message, the chat so far and the campaign notes that match, **DM-only notes included**, to HailIQ and on to a hosted model. Prep's requests include the ones that title your chats, and everything the Obsidian plugin asks for, such as the text of a note you ask it to edit. LoreIQ says so and asks once before it turns HailIQ on. Searching your lore always uses Ollama, never HailIQ. With no address and key set, or with both modes on Ollama, nothing goes to HailIQ, and your notes stay on your computer as long as Ollama runs there too. If `LOREIQ_OLLAMA_URL` points at another machine, that machine gets them.

Two choices go with every HailIQ reply:

| Choice | Options |
| --- | --- |
| **Paid replies** | **Free only** (the default): only free models answer, so replies never cost money. **Free first:** a paid model answers when no free one can. **Paid:** paid models answer. |
| **Who may answer** | **Any provider** (the default), including free ones that may keep what's sent or train their models on it. **Only providers that don't train on it**, by their terms. |

**When HailIQ fails,** Ollama answers instead, so keep Ollama's models installed. That covers HailIQ being unreachable, refusing the request, or sending no text within 10 seconds (Live) or 30 seconds (Prep). Once text has started, LoreIQ shows the error instead of switching partway.

A badge under each reply says who wrote it, such as **HailIQ · groq** or **Ollama**, with the model's name on hover. If Ollama stepped in, a line beside the badge says why.

### The Obsidian plugin

<!-- GIF: the chat panel citing a note (docs/media/flow-obsidian.webp), added once Bob approves it -->

The plugin puts the Co-DM in Obsidian's sidebar, next to the notes it reads. It works on desktop Obsidian 1.15 or later, on the Mac where LoreIQ runs, and talks only to the LoreIQ server at the address in its settings (`http://127.0.0.1:8000` by default). It never calls a model or reads your vault itself: LoreIQ does both, so the plugin's answers match the web app's. Its settings page has the same [HailIQ](#hailiq-replies-from-hosted-models) choices as LoreIQ's Settings, and changing one changes the other.

To install it:

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/BobbyJoeCool/LoreIQ/releases/latest).
2. In your vault, make the folder `.obsidian/plugins/loreiq/` (`.obsidian` is hidden: in Finder, press Cmd+Shift+. to show it) and put the three files in it.
3. In Obsidian, open **Settings › Community plugins**, turn on community plugins if asked, and turn on **LoreIQ**.
4. Start LoreIQ (`npm start`) and connect the campaign's vault to the same vault folder on the Lore tab. The status bar then shows the campaign's name. If several campaigns use the vault, click it or run **Choose campaign for this vault**.

Open the chat with the ribbon icon or the **Open chat** command. Replies name the notes they used, each a link to the note, and the chats are saved in LoreIQ's History with an **Obsidian** badge. With **Use the open note** ticked, the note you're looking at goes first in the lore.

The commands, each bindable to a hotkey in **Settings › Hotkeys** (nothing runs while you type):

- **Ask about the selection:** quotes the selection in the chat, ready for your question.
- **Continue here:** writes about a paragraph at the cursor, carrying on from the text before it.
- **Quick button: NPC, Tavern, Rumor, Complication, Name:** writes the button's ideas into the note, using the selection as their context. These don't add Live cards.
- **Suggest an edit:** say what to change, and the Co-DM proposes a rewrite of the selection or the whole note (up to 6,000 characters). Untick any change you don't want in the diff, then accept or reject. Nothing is written unless you accept, and never over a note that changed meanwhile. The chat panel's **Edit note** button does the same with what you typed in its message box.
- **Fill out the template:** the Co-DM fills the note's empty headings and fields (`**Race:**` and the like), leaving what you wrote alone, and you review it as a diff. The panel's **Fill template** button does the same. The template is the one named by a `template: Person` line in the note's frontmatter (add it to your templates so new notes carry it). Without that line, it's the template whose headings the note shares, or you pick one. For better results, write a guide for each template, saying what each heading and field should hold, as a note in `Templates/Guides/` with the template's name (for example `Templates/Guides/Person.md`).
- **Stop writing:** stops a reply partway and keeps what arrived.

Text written into a note streams in at the cursor, and one undo removes it. If a request fails, the note stays as it was, and a notice says why.

### Backing up and moving a campaign

On the Mac, **Campaigns** has a **Download** button for each campaign. It saves the whole campaign as one JSON file named `loreiq-<campaign>-<date>.json`, holding its lore, saved chats and Live days. **Import campaign** reads such a file back as a new campaign. If a campaign already has that name, the import gets " (imported)" added to it. Search indexing runs again after an import, so searching by meaning may take a moment to catch up. A file from a newer LoreIQ, or one that isn't an export, is refused and nothing is imported.

The file keeps the notes imported from an Obsidian vault, but not the vault's folder. On the imported campaign, connect the same vault on the Lore tab. LoreIQ matches the notes by their place in the vault, so chats that cite them keep working. If you don't have the vault, the Lore tab offers to remove those notes instead.

### Settings

LoreIQ reads the environment variables below, or a `.env` file in the folder it's started from. The models and keep-alives are only defaults: a choice made on the Settings screen wins, until **Reset to default** there.

| Variable | Default | What it sets |
| --- | --- | --- |
| `LOREIQ_HOST` | `127.0.0.1` | Address the server listens on. `0.0.0.0` (or `loreiq --lan`) turns on LAN access for a paired phone |
| `LOREIQ_PORT` | `8000` | Port the server listens on |
| `LOREIQ_PACK` | `codm` | The [edition pack](docs/Edition-Packs.md) LoreIQ's persona, prompts and lore types come from |
| `LOREIQ_OLLAMA_URL` | `http://localhost:11434` | Where Ollama is running |
| `LOREIQ_PREP_MODEL` | `gemma3:12b` | Prep's model (the chat) |
| `LOREIQ_LIVE_MODEL` | `phi4-mini` | Live's model (the quick buttons), picked for speed by the eval set |
| `LOREIQ_PREP_KEEP_ALIVE` | `5m` | How long Prep's model stays loaded after use: `5m`, `15m`, `30m`, `1h` or `2h` |
| `LOREIQ_LIVE_KEEP_ALIVE` | `30m` | The same for Live's model |
| `LOREIQ_EMBED_MODEL` | `embeddinggemma` | The Ollama model that embeds lore for search; changing it re-embeds every note once |
| `LOREIQ_PREP_NUM_CTX` | `8192` | Prep's context window in tokens: room for the persona, the lore and the conversation |
| `LOREIQ_LIVE_NUM_CTX` | `4096` | Live's context window in tokens: a short prompt reads faster |
| `HAILIQ_BASE_URL` | Not set | [HailIQ's](#hailiq-replies-from-hosted-models) address, ending in `/v1`. Without it and the key, every reply comes from Ollama |
| `HAILIQ_KEY` | Not set | LoreIQ's app key for HailIQ. LoreIQ never shows or logs it |
| `LOREIQ_DATA_DIR` | Your system's app-data folder | Where LoreIQ keeps its data |
| `LOREIQ_UI_DIR` | `web/dist` | The built web UI to serve |
| `LOREIQ_LOG_LEVEL` | `info` | Log detail: `debug`, `info`, `warning`, `error` or `critical` |

### Development

```bash
npm run dev        # API with auto-reload on :8000, Vite dev server on :5173
npm test           # Python, web and Obsidian plugin unit tests
npm run test:e2e   # end-to-end tests (Playwright, against a fake Ollama and a fake HailIQ)
```

Open <http://127.0.0.1:5173> while `npm run dev` runs. Ctrl+C stops both servers. The first E2E run needs the Playwright browser: `npm --prefix web exec -- playwright install chromium`.

The Obsidian plugin lives in [`obsidian/`](obsidian/). `npm --prefix obsidian run dev` rebuilds it on save, and `npm --prefix obsidian run dev-vault` makes a test vault from the fixture notes with the plugin installed, at `obsidian/.dev-vault`. Playwright can't drive Obsidian, so before each plugin release the [manual check](obsidian/MANUAL-CHECK.md) is run by hand, against a test server.

#### Prompt eval set

The eval set measures prompt and model changes on the real model, so "is this better?" has an answer. It asks a fixed set of questions about the test vault, answers each one exactly as the chat or the quick button does (each mode on its own default model and context window, unless `--model` or `--num-ctx` sets one for every case), and checks every reply: the number of options and their length, the campaign names it should use, and the things the Co-DM never does (dice, rules, deciding what the players do). It needs Ollama and the models, so it runs locally, never in CI.

```bash
uv run python -m loreiq_core.evals                            # every case, once
uv run python -m loreiq_core.evals --cases live --model gemma3:4b   # try another Live model
uv run python -m loreiq_core.evals --cases prep --repeat 3    # one case file, three runs each
uv run python -m loreiq_core.evals --compare evals/reports/A.json evals/reports/B.json
```

Each run writes a Markdown report and a JSON file to `evals/reports/`. The report holds a summary table, the time to the first word and the total time for every case, and every reply in full. `--compare` lines two runs up case by case and marks what changed between them: the model, the prompts, the cases or the commit. The cases live in [`evals/cases/`](evals/cases/), and the top of each file explains the checks.
