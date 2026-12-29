# Obsidian plugin: manual check

Playwright can't drive Obsidian, so the plugin has unit tests in CI and this check, run by hand before each plugin release. Run it in a development vault made from the test fixtures, against a test server, so your real campaigns and vault are never touched. Record each run (date, version, Obsidian version, what failed) in the release's notes or log.

## Setup

1. Build the plugin and make the development vault, pointed at a test server on port 8765:

   ```bash
   npm --prefix obsidian run build
   npm --prefix obsidian run dev-vault -- --fresh --server http://127.0.0.1:8765
   ```

2. Start a test server with its own data folder, so it has none of your campaigns:

   ```bash
   LOREIQ_DATA_DIR=obsidian/.dev-data LOREIQ_PORT=8765 npm start
   ```

   If it says port 8765 is already in use, a test server is still running from an earlier run: use that one, or stop it first.

3. Open <http://127.0.0.1:8765>, create a campaign named **Vellmark**, and connect its vault to the full path of `obsidian/.dev-vault`. Wait for the import to finish.
4. Make sure Ollama is running with LoreIQ's models (Settings in LoreIQ shows them).
5. In Obsidian, **Open folder as vault** and pick `obsidian/.dev-vault`. Trust the vault's plugins when asked. The folder's name starts with a dot, so macOS hides it: in the file dialog, press Cmd-Shift-. to show it, or Cmd-Shift-G and paste its full path.

## 1. Connection

- [ ] The status bar reads **LoreIQ: Vellmark** shortly after the vault opens.
- [ ] Settings → LoreIQ shows `http://127.0.0.1:8765`; **Test** says LoreIQ answered, with its version.
- [ ] Type a wrong address (`http://127.0.0.1:9`) and press **Test**: it says nothing answered. Put the right one back.
- [ ] Stop the test server and click the status bar: it says LoreIQ isn't running. Start it again and click: Vellmark is back.
- [ ] In LoreIQ, create a second campaign connected to the same vault. **Choose campaign for this vault** lists both; pick Vellmark and it's remembered after **Reload app without saving**. Delete the second campaign.

## 2. Chat panel

- [ ] The ribbon icon and **Open chat** open the panel in the right sidebar, titled Vellmark.
- [ ] Ask "Who is Borin Ironhand?". The reply streams in, renders as Markdown, and ends with **Used:** naming notes, each a link that opens its note.
- [ ] **Why these notes** lists each note with its type and reasons.
- [ ] Ask something about **The Lantern Heist**: its source is marked **DM only**.
- [ ] Ask for a long answer and press **Stop** partway: the text so far stays, marked Stopped.
- [ ] **Reload app without saving**: the panel opens on the same chat.
- [ ] **New chat** empties the panel. In LoreIQ's History, the chat shows the muted **Obsidian** badge.
- [ ] Shift+Enter makes a new line; Enter sends.

## 3. The open note

- [ ] Open **Borin Ironhand**: the panel names it under the messages. Switch tabs to **Brinemoor**: the name follows.
- [ ] Click into the panel's message box: the name stays on the note, not the panel.
- [ ] Open a PDF, image or canvas if the vault has one, or an empty tab: the panel says **No note open**.
- [ ] With **Use the open note** ticked, ask "What does this person want?" while Borin is open: his note comes first in **Why these notes**, as "the note open in Obsidian".
- [ ] Untick it and ask again: the open note isn't listed for that reason. The box stays unticked after **Reload app without saving**. Tick it again.

## 4. Editor commands

Bind a hotkey to one command in Settings → Hotkeys (search "LoreIQ") and use it once.

- [ ] Select a paragraph and run **Ask about the selection**: the panel opens with it quoted in the message box, ready for a question.
- [ ] In a note, put the cursor after a half-finished sentence and run **Continue here**: about a paragraph streams in at the cursor. **Undo** (Cmd+Z) once removes all of it.
- [ ] Run **Continue here** in an empty note: it asks you to write something first.
- [ ] Each **Quick button: NPC, Tavern, Rumor, Complication, Name** is in the palette. Run **Quick button: NPC** on an empty line: ideas stream in on lines of their own, and one undo removes them.
- [ ] Select "the smith of Brinemoor" and run **Quick button: Rumor**: the rumors relate to it and go after the selection, which stays.
- [ ] Start **Continue here** and run **Stop writing** partway: what arrived stays, and one undo removes it.
- [ ] Start **Continue here**, then type a few words elsewhere in the note while it writes: your words stay, and the reply still lands at the cursor.
- [ ] None of these replies shows up in LoreIQ's History or the Live feed.

## 5. Suggest an edit

- [ ] On **Borin Ironhand**, run **Suggest an edit** and ask "add a rumor about the mayor". The modal shows **Writing a proposal…** with **Stop**, then the diff: removed lines struck through, added lines marked, each change with a ticked box.
- [ ] Press **Accept**: the note changes, a notice says how many changes were made, and one undo puts it back.
- [ ] Ask again and untick one change: **Accept** reads **Accept 1 of 2** (or similar) and makes only the ticked ones.
- [ ] Ask again and press **Reject**: the note doesn't change.
- [ ] Ask again, and while the proposal is being written, type a word in the note. Accept: a notice says the note changed, and nothing is applied.
- [ ] Select one paragraph and ask for a change: only that paragraph is proposed and changed. A proposal that changes the frontmatter shows that change too.
- [ ] Press **Stop** while it writes: you're back at the question, with it still filled in.
- [ ] Paste enough text to pass 6,000 characters and run it with nothing selected: a notice asks you to select a part.

- [ ] In the chat panel, with **Borin Ironhand** open, type "add a rumor about the mayor" and press **Edit note**: the same review dialog opens with the proposal on its way, the box empties, and nothing is sent to the chat. **Edit note** is off with the box empty or no note open, and its tooltip says why.

## 6. Fill out the template

The development vault has a Person template in `Templates/`, its guide in `Templates/Guides/Person.md`, and **Odile Varr** (in People) made from it, half filled.

- [ ] Open **Odile Varr** and press **Fill template** in the chat panel. The dialog, titled from the Person template, opens with an empty box. Press **Fill**: it shows **Writing a proposal…**, then a diff that fills Occupation, Voice, Personality, Backstory (in place of its placeholder question) and Connections, following the guide. Race and Description stay as they are. Accept: the note changes, and one undo puts it back.
- [ ] Run **Fill out the template** from the command palette: the same, as a command.
- [ ] Delete the note's `template: Person` line and run it again: the note is matched by its headings, and it still fills from the Person template.
- [ ] Make a note with headings no template has, and run it: a list asks which template the note is from.
- [ ] Rename `Templates/Guides/Person.md` and run it on Odile: a notice says there's no guide, and it fills from the headings. Rename the guide back.
- [ ] Fill every part, then run it: a notice says there's nothing to fill.
- [ ] Press **Fill template** again, type "make her a smuggler" in the box and press **Fill**: the proposal takes it into account.
- [ ] In the live campaign vault, against the real server: add `template: <name>` to a template, write its guide in `Templates/Guides/`, make a note from it, and fill it out. Note anything the Co-DM got wrong.

## 7. HailIQ

This uses the tests' fake HailIQ, so nothing leaves the Mac and nothing costs money. Its replies start with the alias and choices it was sent, such as "HailIQ smart, free, open:".

1. In a second terminal, from the LoreIQ folder: `uv run uvicorn fake_hailiq:app --app-dir tests --port 8181`
2. Start the test server with HailIQ turned off, whatever `.env` says: put `HAILIQ_KEY=` before the start command.

- [ ] Settings → LoreIQ says HailIQ isn't set up, and how to set it up.
- [ ] Stop the test server and press **Check again**: it says LoreIQ isn't running. Start it with `HAILIQ_BASE_URL=http://127.0.0.1:8181 HAILIQ_KEY=hq-fake-key` before the start command and press it again: the choices show, and HailIQ is answering.
- [ ] Set **Prep: answered by** to HailIQ. A dialog says DM-only notes are included. **Cancel**, and the choice is back on Ollama. Do it again and press **Turn on HailIQ**; then Live switches without asking.
- [ ] LoreIQ's own Settings page shows the same choices. Change the privacy choice there, reopen Obsidian's settings, and the change shows.
- [ ] Send a chat message and run **Continue here**: each reply starts with "HailIQ smart", and the chat's has a **HailIQ · groq** badge naming the model on hover. Undo the second. **Suggest an edit** and **Fill out the template** propose text that starts the same way: reject both.
- [ ] Quit Ollama and click the status bar: it reads **LoreIQ: Vellmark ⚠**, the notice says replies are set to come from HailIQ and Ollama isn't running, and the chat still works. Start Ollama again.
- [ ] Stop the fake HailIQ and press **Check again**: it says HailIQ can't be reached, and a chat message is answered by Ollama, with an **Ollama** badge and a line saying it stepped in and why, still there after **Reload app without saving**. **Continue here**, a quick button, **Suggest an edit** and **Fill out the template** each say the same in a pop-up notice, and it isn't in the note or the proposed text. Undo or reject each one. Set both modes back to Ollama.

### With the real HailIQ

Before a release that changes HailIQ, check it once for real. The test vault's made-up notes go to hosted models, and the last two steps can cost a little money. LoreIQ's app in HailIQ's dashboard needs paid use allowed, ideally with a monthly cap.

Start the test server with the real `HAILIQ_BASE_URL` and `HAILIQ_KEY` before the start command, and set both modes to HailIQ.

- [ ] LoreIQ's Settings and Obsidian's both say HailIQ is answering, and offer its aliases.
- [ ] **Free only:** a chat message and a Live tap in LoreIQ, and a chat message and **Continue here** in Obsidian, are all answered. Each badge names a provider, and HailIQ's dashboard shows free models and no cost.
- [ ] **Only providers that don't train on it:** send a chat message. If HailIQ answers, HailIQ's dashboard shows the request as `no-train`, and the provider on the badge is one whose API terms say it doesn't train on what's sent. If none is available, Ollama answers and the line beside its badge says HailIQ has no model for the privacy setting. Set **Who may answer** back to **Any provider**.
- [ ] **Free first:** a chat message in LoreIQ and one in Obsidian are answered, by a free model while one is available.
- [ ] **Paid:** a chat message in LoreIQ and one in Obsidian are answered by a paid model, and the dashboard shows the cost.
- [ ] Set **Paid replies** back to **Free only** and both modes back to Ollama: the next section needs them there.

## 8. When something fails

- [ ] Quit Ollama. The status bar says Ollama isn't running after a click. Send a chat message: the problem line says Ollama can't be reached, and the message comes back to the box. **Continue here** and a quick button show a notice and add nothing to the note. Start Ollama again.
- [ ] Stop the test server mid-reply in the panel: the reply is marked as broken off, and a click on the status bar says LoreIQ isn't running.
- [ ] Start **Continue here**, then turn the plugin off in Settings → Community plugins while it writes: what arrived stays, and nothing more is added. Turn it back on.

## Afterwards

- Stop the test server. `obsidian/.dev-vault` and `obsidian/.dev-data` are ignored by git; delete them or keep them for the next run.
