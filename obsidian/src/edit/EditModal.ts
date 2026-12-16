// Suggest an edit's modal: what to change, then "Writing a proposal…" with Stop, then the diff with
// a checkbox per change and Accept or Reject. It draws an EditFlow; the flow does the work.

import { type App, Modal } from 'obsidian'
import type { Change, Diff } from './diff'
import { type EditFlow, MAX_REQUEST } from './flow'

/** Unchanged lines shown around each change. */
const CONTEXT = 2

/** The words on the question step: the box's placeholder and the button that asks. */
export interface AskWords {
  placeholder: string
  button: string
}

const SUGGEST_WORDS: AskWords = {
  placeholder: 'What should change? For example: add a rumor about the mayor',
  button: 'Suggest',
}

export class EditModal extends Modal {
  private readonly flow: EditFlow
  private readonly heading: string
  private readonly words: AskWords
  private unsubscribe: (() => void) | null = null
  private drawnStage: string | null = null

  constructor(app: App, flow: EditFlow, heading: string, words: AskWords = SUGGEST_WORDS) {
    super(app)
    this.flow = flow
    this.heading = heading
    this.words = words
  }

  onOpen(): void {
    this.modalEl.addClass('loreiq-edit-modal')
    this.setTitle(this.heading)
    this.unsubscribe = this.flow.subscribe(() => this.draw())
    this.draw()
  }

  onClose(): void {
    this.unsubscribe?.()
    this.flow.close()
    this.contentEl.empty()
  }

  private draw(): void {
    const { state } = this.flow
    if (state.stage === 'closed') {
      this.close()
      return
    }
    // Ticking a box redraws only the button, so the list keeps its scroll position.
    if (state.stage === 'review' && this.drawnStage === 'review') {
      this.drawAccept()
      return
    }
    this.drawnStage = state.stage
    this.contentEl.empty()
    if (state.stage === 'ask') this.drawAsk(state.message)
    else if (state.stage === 'writing') this.drawWriting()
    else this.drawReview(state.proposal.diff, state.keep)
  }

  private drawAsk(message: string | null): void {
    const box = this.contentEl.createEl('textarea', {
      cls: 'loreiq-edit-request',
      attr: { placeholder: this.words.placeholder, rows: '3' },
    })
    box.maxLength = MAX_REQUEST
    box.value = this.flow.request
    if (message) this.contentEl.createDiv({ cls: 'loreiq-edit-message', text: message })
    const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
    const suggest = buttons.createEl('button', { cls: 'mod-cta', text: this.words.button })
    const send = () => void this.flow.submit(box.value)
    suggest.addEventListener('click', send)
    box.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        send()
      }
    })
    box.focus()
  }

  private drawWriting(): void {
    this.contentEl.createDiv({ cls: 'loreiq-thinking', text: 'Writing a proposal…' })
    const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
    buttons.createEl('button', { text: 'Stop' }).addEventListener('click', () => this.flow.stop())
  }

  private acceptButton: HTMLButtonElement | null = null

  private drawReview(diff: Diff, keep: boolean[]): void {
    const count = diff.changes.length
    this.contentEl.createDiv({
      cls: 'loreiq-edit-summary',
      text: `${count === 1 ? 'One change' : `${count} changes`} proposed. Untick any you don't want.`,
    })
    const list = this.contentEl.createDiv({ cls: 'loreiq-diff' })
    diff.changes.forEach((change, index) => this.drawChange(list, diff, change, index, keep[index]))
    const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
    this.acceptButton = buttons.createEl('button', { cls: 'mod-cta' })
    this.acceptButton.addEventListener('click', () => void this.flow.accept())
    buttons.createEl('button', { text: 'Reject' }).addEventListener('click', () => this.flow.reject())
    this.drawAccept()
  }

  private drawAccept(): void {
    const { state } = this.flow
    if (state.stage !== 'review' || !this.acceptButton) return
    const kept = state.keep.filter(Boolean).length
    const total = state.keep.length
    this.acceptButton.setText(kept === total ? 'Accept' : `Accept ${kept} of ${total}`)
    this.acceptButton.disabled = kept === 0
  }

  private drawChange(list: HTMLElement, diff: Diff, change: Change, index: number, kept: boolean): void {
    const block = list.createDiv({ cls: 'loreiq-diff-change' })
    const label = block.createEl('label', { cls: 'loreiq-diff-label' })
    const box = label.createEl('input', { type: 'checkbox' })
    box.checked = kept
    box.addEventListener('change', () => this.flow.toggle(index, box.checked))
    label.appendText(` Change ${index + 1}`)

    const lines = block.createEl('pre', { cls: 'loreiq-diff-lines' })
    const line = (cls: string, mark: string, text: string) =>
      lines.createDiv({ cls, text: `${mark} ${text.replace(/\n$/, '')}` })
    for (const text of diff.old.slice(Math.max(0, change.oldStart - CONTEXT), change.oldStart)) {
      line('loreiq-diff-same', ' ', text)
    }
    for (const text of diff.old.slice(change.oldStart, change.oldEnd)) line('loreiq-diff-del', '−', text)
    for (const text of diff.new.slice(change.newStart, change.newEnd)) line('loreiq-diff-add', '+', text)
    for (const text of diff.old.slice(change.oldEnd, change.oldEnd + CONTEXT)) {
      line('loreiq-diff-same', ' ', text)
    }
  }
}
