// The LoreIQ plugin: a thin client for the LoreIQ server on this Mac. It never calls a model
// or reads the vault for the Co-DM: the server does both, so the plugin and the web app match.

import type { EditorView } from '@codemirror/view'
import {
  type Editor,
  FileSystemAdapter,
  type MarkdownFileInfo,
  MarkdownView,
  Notice,
  Plugin,
  requestUrl,
  type TFile,
} from 'obsidian'
import { CampaignPicker } from './campaignPicker'
import { streamFillTemplate, streamSuggestEdit } from './chat/api'
import { CHAT_VIEW, ChatView, chatCampaign } from './chat/ChatView'
import { type CampaignRef, type Connection, checkConnection, nextStep, statusBarText } from './connection'
import { followStreams } from './editor/streamInsert'
import { quoteSelection } from './editor/text'
import { Writer } from './editor/writer'
import { applyProposal, type NoteAccess } from './edit/apply'
import { EditModal } from './edit/EditModal'
import { EditFlow, type FlowDeps } from './edit/flow'
import { cantSend, type EditTarget, editTarget, partOf } from './edit/proposal'
import {
  findTemplate,
  guidePath,
  isTemplatePath,
  matchByHeadings,
  namedTemplate,
  openParts,
  type TemplateNote,
  templatesFolder,
} from './fill/template'
import { TemplatePicker } from './fill/TemplatePicker'
import type { PutJson } from './hailiq/settings'
import type { GetJson } from './health'
import { type LoreIQSettings, settingsFromData } from './settings'
import { LoreIQSettingTab } from './settingsTab'

/** How long a notice from the status bar stays up, in milliseconds. */
const NOTICE_MS = 10_000

export default class LoreIQPlugin extends Plugin {
  declare settings: LoreIQSettings
  /** The last check's result; null until the first finishes. */
  connection: Connection | null = null
  private statusBar: HTMLElement | null = null
  /** Counts checks, so one overtaken by a newer check (a new address) can't show its result. */
  private checks = 0
  private latest: Promise<Connection> | null = null
  private readonly connectionListeners = new Set<(connection: Connection) => void>()
  /** Continue here and the quick buttons, writing into the note. */
  writer!: Writer
  /** The quick buttons that have a command, by id. */
  private readonly quickCommands = new Set<string>()

  /** Load the settings, add the settings page, status bar and commands, then check LoreIQ. */
  async onload(): Promise<void> {
    this.settings = settingsFromData(await this.loadData())
    this.addSettingTab(new LoreIQSettingTab(this.app, this))

    this.statusBar = this.addStatusBarItem()
    this.statusBar.addClass('loreiq-status', 'mod-clickable')
    this.statusBar.setAttribute('aria-label', 'Check LoreIQ')
    this.registerDomEvent(this.statusBar, 'click', () => void this.checkAndExplain())

    this.addCommand({
      id: 'check-connection',
      name: 'Check connection',
      callback: () => void this.checkAndExplain(),
    })
    this.addCommand({
      id: 'choose-campaign',
      name: 'Choose campaign for this vault',
      callback: () => void this.chooseCampaign(),
    })

    this.registerView(CHAT_VIEW, (leaf) => new ChatView(leaf, this))
    this.addRibbonIcon('message-square', 'Open LoreIQ chat', () => void this.openChat())
    this.addCommand({
      id: 'open-chat',
      name: 'Open chat',
      callback: () => void this.openChat(),
    })

    this.addEditorCommands()

    this.showStatus()
    this.app.workspace.onLayoutReady(() => void this.refresh())
  }

  /**
   * The commands that work in a note. Nothing runs while the DM types: each request starts from a
   * command (or its hotkey). The quick buttons' commands come once LoreIQ answers (addQuickCommands).
   */
  private addEditorCommands(): void {
    this.writer = new Writer({
      serverUrl: () => this.settings.serverUrl,
      campaign: () => chatCampaign(this.connection),
      explain: () => void this.checkAndExplain(),
      notice: (message) => new Notice(message, NOTICE_MS),
      onFailure: () => void this.refresh(),
    })
    // On unload (plugin disabled or reloaded), settle a reply still streaming into a note.
    this.register(() => this.writer.dispose())
    this.registerEditorExtension(followStreams)

    this.addCommand({
      id: 'ask-about-selection',
      name: 'Ask about the selection',
      editorCheckCallback: (checking, editor) => {
        const selection = editor.getSelection()
        if (!selection.trim()) return false
        if (!checking) void this.askInChat(quoteSelection(selection))
        return true
      },
    })
    this.addCommand({
      id: 'continue-here',
      name: 'Continue here',
      editorCallback: (editor, view) => {
        const cm = codeMirror(editor)
        if (cm) void this.writer.continueHere(cm, view.file?.path ?? null)
      },
    })
    this.addCommand({
      id: 'suggest-edit',
      name: 'Suggest an edit',
      editorCallback: (editor, view) => {
        const cm = codeMirror(editor)
        if (cm && view.file) this.suggestEdit(cm, view.file)
      },
    })
    this.addCommand({
      id: 'fill-template',
      name: 'Fill out the template',
      editorCallback: (editor, view) => {
        const cm = codeMirror(editor)
        if (cm && view.file) void this.fillTemplate(cm, view.file)
      },
    })
    this.addCommand({
      id: 'stop-writing',
      name: 'Stop writing',
      checkCallback: (checking) => {
        if (!this.writer.busy) return false
        if (!checking) this.writer.stop()
        return true
      },
    })
    this.onConnectionChange((connection) => {
      if (chatCampaign(connection)) void this.addQuickCommands()
    })
  }

  /** One command per quick button in the server's pack, added once each (ids stay, for hotkeys). */
  async addQuickCommands(): Promise<void> {
    let response: { status: number; json: unknown }
    try {
      response = await this.getJson(`${this.settings.serverUrl}/api/pack`)
    } catch {
      return // Tried again after the next successful check.
    }
    for (const button of quickButtons(response)) {
      if (this.quickCommands.has(button.id)) continue
      this.quickCommands.add(button.id)
      this.addCommand({
        id: `quick-${button.id}`,
        name: `Quick button: ${button.label}`,
        editorCallback: (editor: Editor, view: MarkdownView | MarkdownFileInfo) => {
          const cm = codeMirror(editor)
          if (cm) void this.writer.quick(cm, button.id, view.file?.path ?? null)
        },
      })
    }
  }

  /**
   * Suggest an edit: ask the Co-DM to rewrite the selection (or the whole note), show the diff,
   * and apply the changes the DM ticks. The server never writes the vault: this does, through
   * Obsidian, and only if the note is still as it was. With a `request` (the chat panel's Edit
   * note button), the proposal is asked for at once. Returns whether the edit started.
   */
  suggestEdit(editor: EditorView, file: TFile, request?: string): boolean {
    const campaign = chatCampaign(this.connection)
    if (!campaign) {
      void this.checkAndExplain()
      return false
    }
    const { from, to } = editor.state.selection.main
    const target = editTarget(editor.state.doc.toString(), from, to)
    const problem = cantSend(target)
    if (problem) {
      new Notice(problem, NOTICE_MS)
      return false
    }
    const flow = new EditFlow(
      target,
      this.editDeps(file, (request, signal) =>
        streamSuggestEdit(this.settings.serverUrl, campaign.id, partOf(target), request, file.path, signal),
      ),
    )
    const what = target.selection ? 'the selection in ' : ''
    new EditModal(this.app, flow, `Suggest an edit to ${what}${file.basename}`).open()
    if (request !== undefined) void flow.submit(request)
    return true
  }

  /** What an edit flow needs to ask for a proposal (`open`) and apply it to `file`. */
  private editDeps(file: TFile, open: FlowDeps['open'], requestOptional = false): FlowDeps {
    const access: NoteAccess = {
      editor: () => this.editorFor(file),
      process: async (change) => {
        await this.app.vault.process(file, change)
      },
    }
    return {
      open,
      apply: (proposal, keep) => applyProposal(access, proposal, keep),
      notice: (message) => new Notice(message, NOTICE_MS),
      onFailure: () => void this.refresh(),
      requestOptional,
    }
  }

  /**
   * Fill out the note's open headings and fields from its template (#124). The template is the
   * one the frontmatter names (`template: Person`), else the one whose headings the note shares,
   * else the DM picks. Its guide, `Templates/Guides/<name>.md`, says what each part holds. The
   * filled note is reviewed as a diff, as a suggested edit is. Returns whether it started.
   */
  async fillTemplate(editor: EditorView, file: TFile): Promise<boolean> {
    const campaign = chatCampaign(this.connection)
    if (!campaign) {
      void this.checkAndExplain()
      return false
    }
    const note = editor.state.doc.toString()
    const target = editTarget(note, 0, 0)
    const problem = cantSend(target)
    if (problem) {
      new Notice(problem, NOTICE_MS)
      return false
    }
    const folder = templatesFolder(await this.readConfig('templates.json'))
    const templates = await this.templatesIn(folder)
    if (templates.length === 0) {
      new Notice(`No templates found in ${folder}. Set the folder in Settings → Templates.`, NOTICE_MS)
      return false
    }
    const named = namedTemplate(note)
    const template = (named ? findTemplate(templates, named) : null) ?? matchByHeadings(note, templates)
    const start = (chosen: TemplateNote) => void this.startFill(campaign, file, target, folder, chosen)
    if (template) start(template)
    else new TemplatePicker(this.app, templates, start).open()
    return true
  }

  private async startFill(
    campaign: CampaignRef,
    file: TFile,
    target: EditTarget,
    folder: string,
    template: TemplateNote,
  ): Promise<void> {
    const note = target.original
    const open = openParts(note, template.text)
    if (open.length === 0) {
      new Notice(`Nothing to fill in ${file.basename}: every heading and field has text.`, NOTICE_MS)
      return
    }
    const guideFile = this.app.vault.getFileByPath(guidePath(folder, template.name))
    const guide = guideFile ? await this.app.vault.cachedRead(guideFile) : null
    if (guide === null) {
      new Notice(`No guide for ${template.name} at ${guidePath(folder, template.name)}: filling from its headings.`, NOTICE_MS)
    }
    const fill = { note, template: template.name, guide, open }
    const flow = new EditFlow(
      target,
      this.editDeps(
        file,
        (request, signal) =>
          streamFillTemplate(this.settings.serverUrl, campaign.id, { ...fill, request }, file.path, signal),
        true,
      ),
    )
    new EditModal(this.app, flow, `Fill out ${file.basename} from ${template.name}`, {
      placeholder: 'Anything else for the Co-DM? (optional)',
      button: 'Fill',
    }).open()
  }

  /** A file in Obsidian's config folder, or null if it can't be read. */
  private async readConfig(name: string): Promise<string | null> {
    try {
      return await this.app.vault.adapter.read(`${this.app.vault.configDir}/${name}`)
    } catch {
      return null
    }
  }

  /** The templates in the templates folder, guides aside. */
  private async templatesIn(folder: string): Promise<TemplateNote[]> {
    const files = this.app.vault.getMarkdownFiles().filter((f) => isTemplatePath(folder, f.path))
    return Promise.all(files.map(async (f) => ({ name: f.basename, text: await this.app.vault.cachedRead(f) })))
  }

  /**
   * Fill out the note at `path` from its template, for the chat panel's Fill template button. The
   * note has to be open in an editor.
   */
  fillNote(path: string): void {
    const file = this.app.vault.getFileByPath(path)
    const editor = file ? this.editorFor(file) : null
    if (!file || !editor) {
      new Notice('Open the note in the editor to fill it out.', NOTICE_MS)
      return
    }
    void this.fillTemplate(editor, file)
  }

  /**
   * Suggest an edit to the note at `path`, or to its selection, for the chat panel's Edit note
   * button. The note has to be open in an editor. Returns whether the edit started.
   */
  editNote(path: string, request: string): boolean {
    const file = this.app.vault.getFileByPath(path)
    const editor = file ? this.editorFor(file) : null
    if (!file || !editor) {
      new Notice('Open the note in the editor to edit it.', NOTICE_MS)
      return false
    }
    return this.suggestEdit(editor, file, request)
  }

  /**
   * The editor showing `file`, if one is open: the most recent pane's when it shows the note (the
   * one the DM just left for the chat panel), else the first pane that does.
   */
  private editorFor(file: TFile): EditorView | null {
    const showing = (view: unknown): EditorView | null =>
      view instanceof MarkdownView && view.file?.path === file.path
        ? ((view.editor as unknown as { cm?: EditorView }).cm ?? null)
        : null
    let found = showing(this.app.workspace.getMostRecentLeaf()?.view)
    this.app.workspace.iterateAllLeaves((leaf) => {
      found ??= showing(leaf.view)
    })
    return found
  }

  /** Open the chat panel with `text` ahead of the message box's draft. */
  async askInChat(text: string): Promise<void> {
    await this.openChat()
    const view = this.app.workspace.getLeavesOfType(CHAT_VIEW)[0]?.view
    if (view instanceof ChatView) view.quote(text)
  }

  /** Show the chat panel in the right sidebar, opening it there the first time. */
  async openChat(): Promise<void> {
    const { workspace } = this.app
    const open = workspace.getLeavesOfType(CHAT_VIEW)[0]
    const leaf = open ?? workspace.getRightLeaf(false)
    if (!leaf) return
    if (!open) await leaf.setViewState({ type: CHAT_VIEW, active: true })
    await workspace.revealLeaf(leaf)
  }

  /** Call `listener` with each new check's result; returns a function that stops it. */
  onConnectionChange(listener: (connection: Connection) => void): () => void {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  /** Store the settings in the plugin's data.json in the vault. */
  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
  }

  /** The vault's folder on this Mac, or null for a vault that isn't one (mobile, or a test). */
  vaultPath(): string | null {
    const adapter = this.app.vault.adapter
    return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : null
  }

  /**
   * Check LoreIQ again and show the result in the status bar. Only the newest check counts: an
   * older one still running resolves to the newer one's result instead of its own.
   */
  refresh(): Promise<Connection> {
    const check = ++this.checks
    this.connection = null
    this.showStatus()
    const running = checkConnection(
      this.settings.serverUrl,
      this.vaultPath(),
      this.settings.campaignId,
      this.getJson,
    ).then((result) => {
      if (check === this.checks) {
        this.connection = result
        this.showStatus()
        for (const listener of this.connectionListeners) listener(result)
      }
      return result
    })
    this.latest = running
    return running.then((result) => (check === this.checks ? result : this.latest!))
  }

  /** The status bar click: check, say what was found, and offer the next step. */
  async checkAndExplain(): Promise<void> {
    const connection = await this.refresh()
    const step = nextStep(connection)
    if (step === 'choose' && connection.kind === 'choose') {
      this.pick(connection.campaigns)
      return
    }
    const message = document.createDocumentFragment()
    message.createSpan({ text: connection.message })
    if (step === 'open-loreiq') {
      const button = message.createEl('button', { text: 'Open LoreIQ', cls: 'loreiq-notice-button' })
      button.addEventListener('click', () => window.open(`${this.settings.serverUrl}/campaigns`))
    }
    new Notice(message, NOTICE_MS)
  }

  /**
   * The Choose campaign command: the picker whenever several campaigns use this vault, even after
   * one was picked, so the DM can switch.
   */
  async chooseCampaign(): Promise<void> {
    const connection = await this.refresh()
    if (connection.kind === 'choose' || (connection.kind === 'ready' && connection.campaigns.length > 1)) {
      this.pick(connection.campaigns)
      return
    }
    new Notice(
      connection.kind === 'ready'
        ? `Only ${connection.campaign.name} uses this vault.`
        : connection.message,
      NOTICE_MS,
    )
  }

  /** Open the campaign picker; the choice is remembered for this vault. */
  private pick(campaigns: CampaignRef[]): void {
    new CampaignPicker(this.app, campaigns, async (campaign) => {
      this.settings.campaignId = campaign.id
      await this.saveSettings()
      await this.refresh()
    }).open()
  }

  /** Put the current state in the status bar. */
  private showStatus(): void {
    this.statusBar?.setText(statusBarText(this.connection))
    this.statusBar?.setAttribute('aria-label', this.connection?.message ?? 'Checking LoreIQ')
  }

  /**
   * A one-off JSON GET. Obsidian's requestUrl isn't bound by CORS, which suits short calls;
   * streamed replies need fetch, and the server's CORS rule for Obsidian.
   */
  getJson: GetJson = async (url) => answerOf(await requestUrl({ url, method: 'GET', throw: false }))

  /** A one-off PUT with a JSON body, for the settings LoreIQ keeps. */
  putJson: PutJson = async (url, body) =>
    answerOf(
      await requestUrl({
        url,
        method: 'PUT',
        contentType: 'application/json',
        body: JSON.stringify(body),
        throw: false,
      }),
    )
}

/**
 * A response's status and JSON.
 *
 * @param response - What requestUrl answered.
 * @returns Both, with null for a body that isn't JSON (the callers report that as "not LoreIQ").
 */
function answerOf(response: { status: number; json: unknown }): { status: number; json: unknown } {
  let json: unknown = null
  try {
    json = response.json // a getter, which throws when the body isn't JSON
  } catch {
    // Left null.
  }
  return { status: response.status, json }
}

/** The pack's quick buttons from GET /api/pack's answer; none when it isn't one. */
export function quickButtons(response: { status: number; json: unknown }): { id: string; label: string }[] {
  if (response.status !== 200) return []
  const buttons = (response.json as { quick_buttons?: unknown } | null)?.quick_buttons
  if (!Array.isArray(buttons)) return []
  return buttons.filter(
    (b): b is { id: string; label: string } =>
      typeof b === 'object' && b !== null && typeof b.id === 'string' && typeof b.label === 'string',
  )
}

/** The editor's CodeMirror view: Obsidian's editor wraps one, though its types don't say so. */
function codeMirror(editor: Editor): EditorView | null {
  const cm = (editor as unknown as { cm?: EditorView }).cm
  if (cm) return cm
  new Notice("LoreIQ can't write in this editor.", NOTICE_MS)
  return null
}
