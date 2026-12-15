// A stand-in for the `obsidian` module, which only exists inside Obsidian. Tests import the
// plugin's modules through it; it has just enough for them to load and for main.ts to run.

/** Obsidian's additions to HTMLElement that the plugin uses, on a plain object. */
export class FakeElement {
  text = ''
  classes = new Set<string>()
  attributes = new Map<string, string>()
  listeners = new Map<string, () => void>()
  setText(text: string): void {
    this.text = text
  }
  addClass(...names: string[]): void {
    for (const name of names) this.classes.add(name)
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  click(): void {
    this.listeners.get('click')?.()
  }
}

export class FileSystemAdapter {
  private readonly basePath: string
  constructor(basePath: string) {
    this.basePath = basePath
  }
  getBasePath(): string {
    return this.basePath
  }
}

export const notices: { message: unknown; duration?: number }[] = []

export class Notice {
  constructor(message: unknown, duration?: number) {
    notices.push({ message, duration })
  }
}

export class Plugin {
  app: {
    vault: { adapter: unknown }
    workspace: { onLayoutReady: (callback: () => void) => void }
  } = {
    vault: { adapter: new FileSystemAdapter('/Users/dm/Vaults/Zaonus') },
    workspace: { onLayoutReady: () => {} },
  }
  statusBarItems: FakeElement[] = []
  commands: { id: string; name: string; callback: () => void }[] = []
  async loadData(): Promise<unknown> {
    return null
  }
  async saveData(_data: unknown): Promise<void> {}
  addSettingTab(_tab: unknown): void {}
  addStatusBarItem(): FakeElement {
    const item = new FakeElement()
    this.statusBarItems.push(item)
    return item
  }
  addCommand(command: { id: string; name: string; callback: () => void }): void {
    this.commands.push(command)
  }
  registerDomEvent(element: FakeElement, type: string, callback: () => void): void {
    element.listeners.set(type, callback)
  }
}

export class PluginSettingTab {
  containerEl = {}
  constructor(_app: unknown, _plugin: unknown) {}
}

export class Setting {
  constructor(_containerEl: unknown) {}
}

export class SuggestModal<T> {
  static opened: SuggestModal<unknown>[] = []
  readonly app: unknown
  constructor(app: unknown) {
    this.app = app
  }
  setPlaceholder(_text: string): void {}
  open(): void {
    SuggestModal.opened.push(this as SuggestModal<unknown>)
  }
  getSuggestions(_query: string): T[] {
    return []
  }
  onChooseSuggestion(_item: T): void {}
}

export type App = object

export function debounce<T extends unknown[]>(callback: (...args: T) => void): (...args: T) => void {
  return callback
}

export async function requestUrl(_request: unknown): Promise<{ status: number; json: unknown }> {
  throw new Error('requestUrl is not available in tests')
}
