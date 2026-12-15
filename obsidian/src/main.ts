// The LoreIQ plugin: a thin client for the LoreIQ server on this Mac. It never calls a model
// or reads the vault for the Co-DM: the server does both, so the plugin and the web app match.

import { Plugin, requestUrl } from 'obsidian'
import type { GetJson } from './health'
import { type LoreIQSettings, settingsFromData } from './settings'
import { LoreIQSettingTab } from './settingsTab'

export default class LoreIQPlugin extends Plugin {
  declare settings: LoreIQSettings

  /** Load the settings and add the plugin's settings page. */
  async onload(): Promise<void> {
    this.settings = settingsFromData(await this.loadData())
    this.addSettingTab(new LoreIQSettingTab(this.app, this))
  }

  /** Store the settings in the plugin's data.json in the vault. */
  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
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
      // Not JSON: checkHealth reports that as "not a LoreIQ server".
    }
    return { status: response.status, json }
  }
}
