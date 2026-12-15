// The LoreIQ plugin: a thin client for the LoreIQ server on this Mac. It never calls a model
// or reads the vault for the Co-DM: the server does both, so the plugin and the web app match.

import { FileSystemAdapter, Notice, Plugin, requestUrl } from 'obsidian'
import { CampaignPicker } from './campaignPicker'
import { type CampaignRef, type Connection, checkConnection, nextStep, statusBarText } from './connection'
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

    this.showStatus()
    this.app.workspace.onLayoutReady(() => void this.refresh())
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
  getJson: GetJson = async (url) => {
    const response = await requestUrl({ url, method: 'GET', throw: false })
    let json: unknown = null
    try {
      json = response.json
    } catch {
      // Not JSON: the callers report that as "not LoreIQ".
    }
    return { status: response.status, json }
  }
}
