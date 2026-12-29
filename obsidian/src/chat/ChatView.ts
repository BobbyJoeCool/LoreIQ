// The chat panel in Obsidian's right sidebar: the campaign's conversation, its sources (each a
// link to its note), Stop, New chat, the open note with its toggle, and the message box. It draws a ChatSession; the plugin
// tells it when the connection (and so the campaign) changes.

import { ItemView, MarkdownRenderer, type WorkspaceLeaf } from 'obsidian'
import type { CampaignRef, Connection } from '../connection'
import type LoreIQPlugin from '../main'
import { editButton, fillButton } from './editButton'
import { drawAnswer } from './answer'
import { getLatestConversation, type Source, streamChat } from './api'
import { problemText, reasonText, searchedWithout, usedLine } from './messages'
import { focusFile, type OpenNote, OpenNoteTracker } from './openNote'
import { ChatSession, MAX_MESSAGE_LENGTH, type Turn, type TurnSources } from './session'

export const CHAT_VIEW = 'loreiq-chat'

/** The campaign a connection lets the panel chat in: ready, or found with Ollama off. */
export function chatCampaign(connection: Connection | null): CampaignRef | null {
  if (connection?.kind === 'ready') return connection.campaign
  if (connection?.kind === 'ollama-off') return connection.campaign
  return null
}

/** The server and campaign a chat session talks to: a change to either means a new session. */
export interface SessionKey {
  serverUrl: string
  campaignId: number
}

/**
 * Whether a connection change keeps the panel's session or opens a new one. A connection with no
 * campaign (LoreIQ stopped, say) keeps the session, so its turns and an unsent draft survive until
 * LoreIQ is back; only a different server or campaign starts over.
 */
export function nextSession(
  current: SessionKey | null,
  campaign: CampaignRef | null,
  serverUrl: string,
): 'keep' | 'open' {
  if (!campaign) return 'keep'
  if (current && current.serverUrl === serverUrl && current.campaignId === campaign.id) return 'keep'
  return 'open'
}

export class ChatView extends ItemView {
  private readonly plugin: LoreIQPlugin
  private session: ChatSession | null = null
  private campaign: CampaignRef | null = null
  private serverUrl = ''
  /** Whether the connection lets the panel send now; the session stays while it can't. */
  private available = false
  private unsubscribe: (() => void) | null = null
  private stopListening: (() => void) | null = null
  /** The reply's last drawn text and state, so streaming re-renders only what changed. */
  private drawn = new Map<number, string>()
  private frame: number | null = null
  private openNote: OpenNoteTracker | null = null
  /** A selection to quote in the message box, waiting for the session to load. */
  private pendingQuote: string | null = null

  private statusEl!: HTMLElement
  private chatTitleEl!: HTMLElement
  private newChatButton!: HTMLButtonElement
  private messagesEl!: HTMLElement
  private problemEl!: HTMLElement
  private noteToggle!: HTMLInputElement
  private noteNameEl!: HTMLElement
  private input!: HTMLTextAreaElement
  private sendButton!: HTMLButtonElement
  private editButton!: HTMLButtonElement
  private fillButton!: HTMLButtonElement

  constructor(leaf: WorkspaceLeaf, plugin: LoreIQPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  getViewType(): string {
    return CHAT_VIEW
  }

  getDisplayText(): string {
    return 'LoreIQ chat'
  }

  getIcon(): string {
    return 'message-square'
  }

  /** Build the panel and follow the plugin's connection. */
  async onOpen(): Promise<void> {
    const root = this.contentEl
    root.empty()
    root.addClass('loreiq-chat')

    const header = root.createDiv({ cls: 'loreiq-chat-header' })
    this.chatTitleEl = header.createDiv({ cls: 'loreiq-chat-title', text: 'LoreIQ' })
    this.newChatButton = header.createEl('button', { text: 'New chat' })
    this.newChatButton.addEventListener('click', () => this.session?.newChat())

    this.statusEl = root.createDiv({ cls: 'loreiq-chat-status' })
    this.messagesEl = root.createDiv({ cls: 'loreiq-chat-messages' })
    this.messagesEl.setAttribute('aria-live', 'polite')
    this.problemEl = root.createDiv({ cls: 'loreiq-chat-problem' })

    // The open note goes with each message while this is ticked; the choice is remembered.
    const context = root.createDiv({ cls: 'loreiq-chat-context' })
    const label = context.createEl('label')
    this.noteToggle = label.createEl('input', { type: 'checkbox' })
    this.noteToggle.checked = this.plugin.settings.useOpenNote
    label.appendText(' Use the open note')
    this.noteToggle.addEventListener('change', () => {
      this.plugin.settings.useOpenNote = this.noteToggle.checked
      void this.plugin.saveSettings()
      this.drawOpenNote(this.openNote?.note ?? null)
    })
    this.noteNameEl = context.createDiv({ cls: 'loreiq-chat-note' })

    const composer = root.createDiv({ cls: 'loreiq-chat-composer' })
    this.input = composer.createEl('textarea', {
      attr: { placeholder: 'Message the Co-DM', 'aria-label': 'Message the Co-DM', rows: '3' },
    })
    this.input.maxLength = MAX_MESSAGE_LENGTH
    this.input.addEventListener('input', () => {
      this.session?.setDraft(this.input.value)
      this.drawControls()
    })
    this.input.addEventListener('keydown', (event) => {
      // Enter sends; Shift+Enter is a new line. Never send mid-composition (IME).
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        this.send()
      }
    })
    const buttons = composer.createDiv({ cls: 'loreiq-chat-buttons' })
    // What's typed becomes a Suggest an edit request for the open note; nothing goes to the chat.
    this.editButton = buttons.createEl('button', { text: 'Edit note' })
    this.editButton.addEventListener('click', () => this.editOpenNote())
    this.fillButton = buttons.createEl('button', { text: 'Fill template' })
    this.fillButton.addEventListener('click', () => this.fillOpenNote())
    this.sendButton = buttons.createEl('button', { cls: 'mod-cta', text: 'Send' })
    this.sendButton.addEventListener('click', () => {
      if (this.session?.streaming) this.session.stop()
      else this.send()
    })

    this.openNote = new OpenNoteTracker(this.app, (note) => this.drawOpenNote(note))
    this.openNote.start((ref) => this.registerEvent(ref))
    this.drawOpenNote(this.openNote.note)

    this.stopListening = this.plugin.onConnectionChange((connection) => this.follow(connection))
    this.follow(this.plugin.connection)
  }

  /** Stop any reply and let go of the session. */
  async onClose(): Promise<void> {
    this.stopListening?.()
    this.closeSession()
  }

  private send(): void {
    if (this.available) void this.session?.send()
  }

  /** Fill out the open note from its template. */
  private fillOpenNote(): void {
    this.openNote?.update()
    const note = this.openNote?.note ?? null
    if (note && fillButton(note, this.available).enabled) this.plugin.fillNote(note.path)
  }

  /** Hand the box's text to Suggest an edit for the open note, and empty the box if it started. */
  private editOpenNote(): void {
    this.openNote?.update()
    const note = this.openNote?.note ?? null
    const draft = this.session?.draft ?? ''
    if (!note || !editButton(note, draft, this.available).enabled) return
    if (this.plugin.editNote(note.path, draft.trim())) {
      this.session?.setDraft('')
      this.draw()
    }
  }

  /** Switch to the connection's server and campaign (a new session), or show why it can't chat. */
  private follow(connection: Connection | null): void {
    const campaign = chatCampaign(connection)
    const serverUrl = this.plugin.settings.serverUrl
    const key = this.campaign ? { serverUrl: this.serverUrl, campaignId: this.campaign.id } : null
    if (campaign && nextSession(key, campaign, serverUrl) === 'open') {
      this.closeSession()
      this.campaign = campaign
      this.serverUrl = serverUrl
      this.openSession(campaign, serverUrl)
    }
    this.available = campaign !== null
    this.chatTitleEl.setText(this.campaign ? this.campaign.name : 'LoreIQ')
    this.statusEl.empty()
    if (connection === null) {
      this.statusEl.setText('Checking LoreIQ…')
    } else if (connection.kind !== 'ready') {
      this.statusEl.createSpan({ text: connection.message })
      const again = this.statusEl.createEl('button', { text: 'Check again' })
      again.addEventListener('click', () => void this.plugin.checkAndExplain())
    } else if (connection.warning) {
      this.statusEl.setText(connection.warning)
    }
    this.draw()
  }

  /**
   * Put quoted text ahead of the message box's draft, for "Ask LoreIQ about the selection". It
   * waits for a session to load if there's none yet, and goes in then.
   */
  quote(text: string): void {
    this.pendingQuote = (this.pendingQuote ?? '') + text
    this.applyQuote()
  }

  private applyQuote(): void {
    const session = this.session
    if (!this.pendingQuote || !session?.loaded || session.streaming) return
    session.setDraft(this.pendingQuote + session.draft)
    this.pendingQuote = null
    this.input.value = session.draft
    this.drawControls()
    this.input.focus()
    this.input.setSelectionRange(this.input.value.length, this.input.value.length)
  }

  /** A session bound to one server and campaign, so it never sends a conversation elsewhere. */
  private openSession(campaign: CampaignRef, serverUrl: string): void {
    const { plugin } = this
    this.session = new ChatSession(
      // The note is read as the message goes, so it's whichever note is open then.
      (conversationId, message, signal) =>
        streamChat(serverUrl, campaign.id, conversationId, message, this.focusFile(), signal),
      () => getLatestConversation(serverUrl, campaign.id, plugin.getJson),
      // A failed request may mean LoreIQ or Ollama went away: check, so the status bar says so.
      () => void plugin.refresh(),
    )
    this.unsubscribe = this.session.subscribe(() => this.scheduleDraw())
    this.input.value = ''
    void this.session.load()
  }

  /** The open note's path when the toggle is on, for the message being sent. */
  private focusFile(): string | null {
    this.openNote?.update()
    return focusFile(this.openNote?.note ?? null, this.plugin.settings.useOpenNote)
  }

  /** Name the open note; dimmed while the toggle is off. */
  private drawOpenNote(note: OpenNote | null): void {
    this.drawControls()
    this.noteNameEl.setText(note ? note.name : 'No note open')
    this.noteNameEl.toggleClass('is-off', !note || !this.plugin.settings.useOpenNote)
    if (note) this.noteNameEl.setAttribute('aria-label', note.path)
    else this.noteNameEl.removeAttribute('aria-label')
  }

  private closeSession(): void {
    this.unsubscribe?.()
    this.session?.dispose()
    this.session = null
    this.unsubscribe = null
    this.drawn.clear()
    this.messagesEl?.empty()
  }

  /** Redraw at most once a frame while text streams in. */
  private scheduleDraw(): void {
    if (this.frame !== null) return
    this.frame = window.requestAnimationFrame(() => {
      this.frame = null
      this.draw()
    })
  }

  private draw(): void {
    this.applyQuote()
    const session = this.session
    this.drawTurns(session?.turns ?? [])
    this.problemEl.setText(session?.problem ? problemText(session.problem) : '')
    // The box follows the session's draft: emptied as a message goes, and refilled if the server
    // didn't take it. Typing keeps the draft in step, so this never overwrites what's typed.
    if (session && this.input.value !== session.draft) {
      this.input.value = session.draft
    }
    this.drawControls()
  }

  private drawControls(): void {
    const session = this.session
    const streaming = session?.streaming ?? false
    this.sendButton.setText(streaming ? 'Stop' : 'Send')
    this.sendButton.disabled = !session || (!streaming && (!this.available || !session.canSend()))
    this.input.disabled = !session?.loaded
    this.newChatButton.disabled = !session || !this.available || streaming || session.turns.length === 0
    const edit = editButton(this.openNote?.note ?? null, session?.draft ?? '', this.available && !!session?.loaded)
    this.editButton.disabled = !edit.enabled
    this.editButton.setAttribute('aria-label', edit.hint)
    const fill = fillButton(this.openNote?.note ?? null, this.available && !!session?.loaded)
    this.fillButton.disabled = !fill.enabled
    this.fillButton.setAttribute('aria-label', fill.hint)
  }

  /** Draw new turns and redraw changed ones; turns no longer there are removed. */
  private drawTurns(turns: Turn[]): void {
    const keep = new Set(turns.map((turn) => String(turn.id)))
    for (const el of Array.from(this.messagesEl.children)) {
      const id = (el as HTMLElement).dataset.turn
      if (!id || !keep.has(id)) {
        el.remove()
        if (id) this.drawn.delete(Number(id))
      }
    }
    const atBottom =
      this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 40
    for (const turn of turns) {
      const signature = `${turn.state}|${turn.content.length}|${turn.sources?.entries.length ?? -1}`
      if (this.drawn.get(turn.id) === signature) continue
      this.drawn.set(turn.id, signature)
      let el = this.messagesEl.querySelector<HTMLElement>(`[data-turn="${turn.id}"]`)
      if (!el) {
        el = this.messagesEl.createDiv({ cls: `loreiq-turn loreiq-turn-${turn.role}` })
        el.dataset.turn = String(turn.id)
        el.setAttribute('aria-label', turn.role === 'user' ? 'You' : 'Co-DM')
      }
      this.drawTurn(el, turn)
    }
    if (atBottom) this.messagesEl.scrollTop = this.messagesEl.scrollHeight
  }

  private drawTurn(el: HTMLElement, turn: Turn): void {
    el.empty()
    const body = el.createDiv({ cls: 'loreiq-turn-body' })
    if (turn.role === 'user') {
      body.setText(turn.content)
      return
    }
    if (turn.content) {
      void MarkdownRenderer.render(this.app, turn.content, body, '', this)
    } else if (turn.state === 'streaming') {
      body.createSpan({ cls: 'loreiq-thinking', text: 'Thinking…' })
    }
    if (turn.state === 'stopped') el.createDiv({ cls: 'loreiq-turn-note', text: 'Stopped.' })
    if (turn.state === 'failed') el.createDiv({ cls: 'loreiq-turn-note', text: 'This reply broke off.' })
    if (turn.sources && turn.state !== 'streaming') this.drawSources(el, turn.sources)
  }

  /** Who wrote the reply, then "Used:" with each note as a link and the reasons behind "Why these notes". */
  private drawSources(el: HTMLElement, { entries, searchNote, answer }: TurnSources): void {
    const box = el.createDiv({ cls: 'loreiq-sources' })
    drawAnswer(box, answer)
    if (entries.length === 0) {
      box.createDiv({ text: 'No campaign notes used' })
      if (searchNote) box.createDiv({ text: searchedWithout(searchNote) })
      return
    }
    const { shown, more } = usedLine(entries)
    const used = box.createDiv({ cls: 'loreiq-sources-used' })
    used.appendText('Used: ')
    shown.forEach((entry, index) => {
      if (index > 0) used.appendText(', ')
      this.sourceLink(used, entry)
    })
    if (more > 0) used.appendText(` +${more} more`)

    const details = box.createEl('details')
    details.createEl('summary', { text: 'Why these notes' })
    const list = details.createEl('ul')
    for (const entry of entries) {
      const item = list.createEl('li')
      this.sourceLink(item, entry)
      item.appendText(` (${entry.type}): ${entry.reasons.map(reasonText).join(', ')} `)
      item.createSpan({ cls: 'loreiq-score', text: `(${entry.score.toFixed(3)})` })
    }
    if (searchNote) details.createEl('p', { text: searchedWithout(searchNote) })
  }

  /** A source's name: a link to its note, or plain text for an entry written in LoreIQ. */
  private sourceLink(parent: HTMLElement, entry: Source): void {
    if (entry.vault_file) {
      const path = entry.vault_file
      const link = parent.createEl('a', { cls: 'internal-link', text: entry.name, href: path })
      link.addEventListener('click', (event) => {
        event.preventDefault()
        void this.app.workspace.openLinkText(path, '', event.metaKey || event.ctrlKey)
      })
    } else {
      parent.createSpan({ text: entry.name })
    }
    if (entry.dm_only) parent.createSpan({ cls: 'loreiq-dm-only', text: 'DM only' })
  }
}
