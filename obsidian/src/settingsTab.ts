// The plugin's page in Obsidian's settings: the server address with a Test button, and HailIQ's
// choices, which the server keeps.

import { type App, debounce, PluginSettingTab, Setting } from 'obsidian'
import { HailIQSection } from './hailiq/section'
import { testServerAddress } from './health'
import type LoreIQPlugin from './main'
import { normalizeServerUrl } from './settings'

export class LoreIQSettingTab extends PluginSettingTab {
  private readonly plugin: LoreIQPlugin
  /** Check the new address once typing pauses, not on every key. */
  private readonly refreshSoon: () => void
  private hailiq: HailIQSection | null = null

  constructor(app: App, plugin: LoreIQPlugin) {
    super(app, plugin)
    this.plugin = plugin
    this.refreshSoon = debounce(
      () => {
        void plugin.refresh()
        void this.hailiq?.load()
      },
      800,
      true,
    )
  }

  /** Draw the page: the address field, which saves only a valid address, Test, and HailIQ. */
  display(): void {
    const { containerEl } = this
    containerEl.empty()

    const result = containerEl.createDiv({ cls: 'loreiq-test-result' })
    const show = (text: string, ok: boolean) => {
      result.setText(text)
      result.toggleClass('is-ok', ok)
      result.toggleClass('is-error', !ok)
    }

    // What the field shows, valid or not: Test checks this, never an older saved address.
    let typed = this.plugin.settings.serverUrl

    new Setting(containerEl)
      .setName('LoreIQ server')
      .setDesc('Where LoreIQ is running on this Mac. The plugin talks to nothing else.')
      .addText((text) =>
        text
          .setPlaceholder('http://127.0.0.1:8000')
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (value) => {
            typed = value
            const check = normalizeServerUrl(value)
            if (!check.ok) {
              show(check.message, false)
              return
            }
            result.setText('')
            const changed = check.url !== this.plugin.settings.serverUrl
            this.plugin.settings.serverUrl = check.url
            await this.plugin.saveSettings()
            if (!changed) return
            // The choices on screen are the old server's: off the page before anyone edits them.
            this.hailiq?.forget()
            this.refreshSoon()
          }),
      )
      .addButton((button) =>
        button.setButtonText('Test').onClick(async () => {
          button.setDisabled(true)
          show('Checking…', true)
          const result = await testServerAddress(typed, this.plugin.getJson)
          show(result.message, result.ok)
          button.setDisabled(false)
        }),
      )

    containerEl.appendChild(result)

    this.hailiq?.dispose()
    this.hailiq = new HailIQSection(containerEl.createDiv(), {
      app: this.app,
      serverUrl: () => this.plugin.settings.serverUrl,
      get: this.plugin.getJson,
      put: this.plugin.putJson,
      onProviderChange: () => void this.plugin.refresh(),
    })
    void this.hailiq.load()
  }

  /** The page closed: drop whatever is still loading. */
  hide(): void {
    this.hailiq?.dispose()
    this.hailiq = null
    super.hide()
  }
}
