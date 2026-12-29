// Asks before HailIQ is turned on for the first time, saying what gets sent. LoreIQ remembers the
// answer, so the web app and the plugin ask once between them.

import { type App, Modal } from 'obsidian'
import { type HailIQSettings, PRIVACY } from './settings'

export class ConfirmHailIQModal extends Modal {
  private readonly settings: HailIQSettings
  private readonly turnOn: () => Promise<void>
  private readonly onCancel: () => void
  private saving = false
  private confirmed = false

  /**
   * @param app - Obsidian's app.
   * @param settings - The saved choices, so the dialog says who may see the notes.
   * @param turnOn - Saves the switch; rejects with a message for the DM when it can't.
   * @param onCancel - Called when the dialog closes with nothing changed.
   */
  constructor(app: App, settings: HailIQSettings, turnOn: () => Promise<void>, onCancel: () => void) {
    super(app)
    this.settings = settings
    this.turnOn = turnOn
    this.onCancel = onCancel
  }

  /** Draw the question and its two buttons. */
  onOpen(): void {
    this.setTitle('Send notes to HailIQ?')
    const { contentEl } = this
    const privacy = PRIVACY[this.settings.privacy]
    contentEl.createEl('p', {
      text: 'With HailIQ on, each reply sends your message, the chat so far and the campaign notes that match it to models on the internet. That includes DM-only notes.',
    })
    contentEl.createEl('p', {
      text: `Providers allowed now: ${privacy.label.toLowerCase()}. ${privacy.meaning}`,
    })
    contentEl.createEl('p', {
      text: 'LoreIQ asks this once, for Live and Prep together. Either can go back to Ollama any time.',
    })
    const problem = contentEl.createEl('p', { cls: 'loreiq-hailiq-problem' })
    const buttons = contentEl.createDiv({ cls: 'modal-button-container' })
    const cancel = buttons.createEl('button', { text: 'Cancel' })
    const confirm = buttons.createEl('button', { text: 'Turn on HailIQ', cls: 'mod-cta' })
    cancel.addEventListener('click', () => this.close())
    confirm.addEventListener('click', () => void this.confirm(problem, [cancel, confirm]))
  }

  /**
   * Turn HailIQ on, and close once it's saved; a failure is shown and the question stays.
   *
   * @param problem - Where a failure is shown.
   * @param buttons - Off while saving.
   */
  private async confirm(problem: HTMLElement, buttons: HTMLButtonElement[]): Promise<void> {
    if (this.saving) return
    this.saving = true
    problem.setText('')
    for (const button of buttons) button.disabled = true
    try {
      await this.turnOn()
      this.confirmed = true
    } catch (error) {
      problem.setText(`Couldn't save: ${(error as Error).message}`)
      for (const button of buttons) button.disabled = false
    }
    this.saving = false
    if (this.confirmed) this.close()
  }

  /** Close, unless the answer is being saved (Escape and the X come here too): it's too late to cancel. */
  close(): void {
    if (!this.saving) super.close()
  }

  /** Empty the dialog, and say so when nothing changed. */
  onClose(): void {
    this.contentEl.empty()
    if (!this.confirmed) this.onCancel()
  }
}
