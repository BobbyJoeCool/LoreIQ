// The HailIQ part of the plugin's settings page (#132): who answers in Live and Prep, the alias, and
// the paid replies and privacy choices. All of it is the server's, shared with the web app.

import { type App, type ButtonComponent, type DropdownComponent, Setting } from 'obsidian'
import type { GetJson } from '../health'
import { ConfirmHailIQModal } from './ConfirmModal'
import {
  aliasChoices,
  type HailIQSettings,
  loadHailIQ,
  loadSettings,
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
  private checkAgain: ButtonComponent | null = null
  private confirming: ConfirmHailIQModal | null = null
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
    this.forget()
    const load = this.loads
    const loaded = await loadHailIQ(this.deps.serverUrl(), this.deps.get)
    if (load !== this.loads) return
    this.loaded = loaded
    this.draw()
  }

  /**
   * Take the choices off the page, with any open confirmation: they're another server's once the
   * address changes. Results still on their way are dropped too.
   */
  forget(): void {
    this.loads++
    this.loaded = null
    this.problem = null
    this.confirming?.close()
    this.confirming = null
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
    this.checkAgain = null
    const heading = new Setting(this.el).setName('HailIQ').setHeading()
    const { loaded } = this
    if (loaded === null) {
      heading.setDesc('Checking…')
      return
    }
    heading.addButton((button) => {
      this.checkAgain = button
      button.setButtonText('Check again').onClick(() => void this.load())
    })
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
          .onChange((alias) => void this.save(`${mode}.alias`, (url) => saveMode(url, mode, { alias }, this.deps.put)))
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
              void this.save(field, (url) => saveHailIQ(url, { [field]: value }, this.deps.put)),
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
    if (provider === 'hailiq' && !settings.hailiq.confirmed) {
      void this.confirm(mode)
      return
    }
    void this.save(`${mode}.provider`, async (url) => {
      const saved = await saveMode(url, mode, { provider }, this.deps.put)
      this.deps.onProviderChange() // even if the page has closed: the status bar shows it too
      return saved
    })
  }

  /**
   * Ask before HailIQ is turned on for the first time. The choices may have changed in the web app
   * since the page opened, so they're loaded again before asking, and once more before saving: the
   * DM agrees only to what's really in force.
   *
   * @param mode - The mode to switch to HailIQ.
   */
  private async confirm(mode: Mode): Promise<void> {
    const key = `${mode}.provider`
    if (!(await this.save(key, (url) => loadSettings(url, this.deps.get)))) return
    if (this.loaded?.kind !== 'ready') return
    const { serverUrl, settings } = this.loaded
    if (settings.hailiq.confirmed) {
      this.pickProvider(settings, mode, 'hailiq') // confirmed in the web app meanwhile
      return
    }
    const load = this.loads
    const turnOn = async (shown: HailIQSettings) => {
      const now = await loadSettings(serverUrl, this.deps.get)
      if (now.hailiq.privacy !== shown.privacy) {
        if (load === this.loads) this.show(now, key)
        return now.hailiq
      }
      const change = { provider: 'hailiq', confirm_hailiq: true } as const
      const saved = await saveMode(serverUrl, mode, change, this.deps.put)
      if (load === this.loads) this.show(saved, key)
      this.deps.onProviderChange()
      this.confirming = null
      return null
    }
    const cancelled = () => {
      this.confirming = null
      this.draw() // so the dropdown goes back to Ollama
    }
    this.confirming = new ConfirmHailIQModal(this.deps.app, settings.hailiq, turnOn, cancelled)
    this.confirming.open()
  }

  /**
   * Run a request with every control off, then show the new settings, or the old ones and why not.
   * Check again is off too: an answer from before the change could overwrite the one after it.
   *
   * @param key - The dropdown that changed, which gets the focus back.
   * @param request - Makes the request, to the server the page's choices came from.
   * @returns Whether it worked and the page still shows that server.
   */
  private async save(
    key: string,
    request: (serverUrl: string) => Promise<ModelSettings>,
  ): Promise<boolean> {
    if (this.loaded?.kind !== 'ready') return false
    const load = this.loads
    for (const dropdown of this.dropdowns.values()) dropdown.setDisabled(true)
    this.checkAgain?.setDisabled(true)
    try {
      const settings = await request(this.loaded.serverUrl)
      if (load === this.loads) this.show(settings, key)
      return load === this.loads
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
