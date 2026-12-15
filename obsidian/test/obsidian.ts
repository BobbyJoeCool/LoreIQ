// A stand-in for the `obsidian` module, which only exists inside Obsidian. Tests import the
// plugin's modules through it; it has just enough for them to load.

export class Plugin {
  async loadData(): Promise<unknown> {
    return null
  }
  async saveData(_data: unknown): Promise<void> {}
  addSettingTab(_tab: unknown): void {}
}

export class PluginSettingTab {
  containerEl = {}
  constructor(_app: unknown, _plugin: unknown) {}
}

export class Setting {
  constructor(_containerEl: unknown) {}
}

export type App = object

export async function requestUrl(_request: unknown): Promise<{ status: number; json: unknown }> {
  throw new Error('requestUrl is not available in tests')
}
