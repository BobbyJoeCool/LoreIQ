// The HailIQ part of the plugin's settings page (#132): who answers in Live and Prep, the alias, and
// the paid replies and privacy choices. All of it is the server's, shared with the web app.

import { type App, type DropdownComponent, Setting } from 'obsidian'
import type { GetJson } from '../health'
import { ConfirmHailIQModal } from './ConfirmModal'
import {
  aliasChoices,
  loadHailIQ,
  type Loaded,
  type Mode,
  type ModelSettings,
  PAID_REPLIES,
  PRIVACY,
  type PutJson,
  saveHailIQ,
  saveMode,
} from './settings'

const MODES: { mode: Mode; title: string; blurb: string }[] = [
  { mode: 'live', title: 'Live', blurb: "The web app's quick buttons at the table." },
  { mode: 'prep', title: 'Prep', blurb: 'The chat, and everything this plugin asks the Co-DM.' },
]

/** What the section needs from the plugin. */
export interface SectionDeps {
  app: App
  serverUrl: () => string
  get: GetJson
  put: PutJson
  /** Called after who answers changes, so the status bar can follow. */
  onProviderChange: () => void
}

export class HailIQSection {
  private readonly el: HTMLElement
  private readonly deps: SectionDeps
  private loaded: Loaded | null = null
  /** Counts loads, so one overtaken by a newer load (a new address) can't show its result. */
  private loads = 0
  private dropdowns = new Map<string, DropdownComponent>()
  private problem: string | null = null

  /**
   * @param el - The section's own element; everything in it is redrawn.
   * @param deps - What it needs from the plugin.
   */
  constructor(el: HTMLElement, deps: SectionDeps) {
    this.el = el
    this.deps = deps
  }

  /** Ask LoreIQ for the settings and show them. Each opening of the page does, so changes made in the web app show. */
  async load(): Promise<void> {
    const load = ++this.loads
    this.loaded = null
    this.problem = null
    this.draw()
    const loaded = await loadHailIQ(this.deps.serverUrl(), this.deps.get)
    if (load !== this.loads) return
    this.loaded = loaded
    this.draw()
  }

  /** Stop showing results: the page closed. */
  dispose(): void {
    this.loads++
  }

  /** Draw what's known now: checking, why there's nothing to change, or the choices. */
  private draw(): void {
    this.el.empty()
    this.dropdowns.clear()
    const heading = new Setting(this.el).setName('HailIQ').setHeading()
    const { loaded } = this
    if (loaded === null) {
      heading.setDesc('Checking…')
      return
    }
    heading.addButton((button) =>
      button.setButtonText('Check again').onClick(() => void this.load()),
    )
    if (loaded.kind !== 'ready') {
      heading.setDesc(loaded.message)
      return
    }
    const { settings, state } = loaded
    heading.setDesc(
      state.state === 'ok'
        ? "Set up, and answering. These choices are LoreIQ's own, so the web app shows them too."
        : `${state.message ?? "HailIQ isn't answering."} Until that's fixed, Ollama answers for any mode set to HailIQ.`,
    )
    for (const each of MODES) this.drawMode(settings, each)
    this.drawChoice('paid_replies', 'Paid replies', PAID_REPLIES, settings.hailiq.paid_replies)
    this.drawChoice('privacy', 'Who may answer', PRIVACY, settings.hailiq.privacy)
    if (this.problem) this.el.createEl('p', { text: this.problem, cls: 'loreiq-hailiq-problem' })
  }

  /**
   * Draw one mode: who answers, and on HailIQ its alias.
   *
   * @param settings - The settings to show.
   * @param shown - The mode and its words.
   */
  private drawMode(settings: ModelSettings, { mode, title, blurb }: (typeof MODES)[number]): void {
    const current = settings[mode]
    const provider = `${mode}.provider`
    new Setting(this.el)
      .setName(`${title}: answered by`)
      .setDesc(blurb)
      .addDropdown((dropdown) => {
        this.dropdowns.set(provider, dropdown)
        dropdown
          .addOption('ollama', 'Ollama, on this Mac')
          .addOption('hailiq', 'HailIQ, over the internet')
          .setValue(current.provider)
          .onChange((value) => this.pickProvider(settings, mode, value as 'ollama' | 'hailiq'))
      })
    if (current.provider !== 'hailiq' || this.loaded?.kind !== 'ready') return

    const { state } = this.loaded
    const { choices, missing } = aliasChoices(current.alias, state)
    new Setting(this.el)
      .setName(`${title}: HailIQ alias`)
      .setDesc(
        missing
          ? `HailIQ has no alias "${current.alias}", so Ollama answers instead. Pick another.`
          : "HailIQ's name for a group of models that suit one job.",
      )
      .addDropdown((dropdown) => {
        this.dropdowns.set(`${mode}.alias`, dropdown)
        for (const [value, label] of choices) dropdown.addOption(value, label)
        dropdown
          .setValue(current.alias)
          .setDisabled(state.state !== 'ok') // no list to pick from
          .onChange((alias) => void this.save(`${mode}.alias`, () => this.saveMode(mode, { alias })))
      })
  }

  /**
   * Draw a choice that goes with every HailIQ reply, described by what the current pick means.
   *
   * @param field - The setting's name on the server.
   * @param name - Its name on the page.
   * @param words - Each value's label and meaning.
   * @param current - The saved value.
   */
  private drawChoice(
    field: 'paid_replies' | 'privacy',
    name: string,
    words: Record<string, { label: string; meaning: string }>,
    current: string,
  ): void {
    new Setting(this.el)
      .setName(name)
      .setDesc(words[current].meaning)
      .addDropdown((dropdown) => {
        this.dropdowns.set(field, dropdown)
        for (const [value, { label }] of Object.entries(words)) dropdown.addOption(value, label)
        dropdown
          .setValue(current)
          .onChange(
            (value) =>
              void this.save(field, () =>
                saveHailIQ(this.deps.serverUrl(), { [field]: value }, this.deps.put),
              ),
          )
      })
  }

  /**
   * Switch who answers in a mode, asking first if HailIQ has never been confirmed.
   *
   * @param settings - The settings on screen.
   * @param mode - The mode.
   * @param provider - Who should answer.
   */
  private pickProvider(settings: ModelSettings, mode: Mode, provider: 'ollama' | 'hailiq'): void {
    const key = `${mode}.provider`
    if (provider === 'ollama' || settings.hailiq.confirmed) {
      void this.save(key, () => this.saveMode(mode, { provider })).then((saved) => {
        if (saved) this.deps.onProviderChange()
      })
      return
    }
    const turnOn = async () => {
      this.show(await this.saveMode(mode, { provider, confirm_hailiq: true }), key)
      this.deps.onProviderChange()
    }
    // Cancelled: draw again, so the dropdown goes back to Ollama.
    new ConfirmHailIQModal(this.deps.app, settings.hailiq, turnOn, () => this.draw()).open()
  }

  /**
   * Save a mode's change on the server.
   *
   * @param mode - The mode.
   * @param change - The fields to change.
   * @returns The whole new settings.
   * @throws Error with a message for the DM when it isn't saved.
   */
  private saveMode(mode: Mode, change: Parameters<typeof saveMode>[2]): Promise<ModelSettings> {
    return saveMode(this.deps.serverUrl(), mode, change, this.deps.put)
  }

  /**
   * Run a save with every dropdown off, then show the new settings, or the old ones and why.
   *
   * @param key - The dropdown that changed, which gets the focus back.
   * @param request - Makes the change.
   * @returns Whether it was saved.
   */
  private async save(key: string, request: () => Promise<ModelSettings>): Promise<boolean> {
    const load = this.loads
    for (const dropdown of this.dropdowns.values()) dropdown.setDisabled(true)
    try {
      const settings = await request()
      if (load === this.loads) this.show(settings, key)
      return true
    } catch (error) {
      if (load === this.loads) {
        this.problem = `Couldn't save: ${(error as Error).message}`
        this.draw()
        this.dropdowns.get(key)?.selectEl.focus()
      }
      return false
    }
  }

  /**
   * Show settings the server just answered with.
   *
   * @param settings - The new settings.
   * @param key - The dropdown to focus, since drawing replaces them all.
   */
  private show(settings: ModelSettings, key: string): void {
    if (this.loaded?.kind !== 'ready') return
    this.loaded = { ...this.loaded, settings }
    this.problem = null
    this.draw()
    this.dropdowns.get(key)?.selectEl.focus()
  }
}
