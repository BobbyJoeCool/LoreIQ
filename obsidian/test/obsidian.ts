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
  async read(path: string): Promise<string> {
    throw new Error(`ENOENT: ${path}`)
  }
}

export const notices: { message: unknown; duration?: number }[] = []

export class Notice {
  constructor(message: unknown, duration?: number) {
    notices.push({ message, duration })
  }
}

/** A sidebar leaf that records the view it was given. */
export class FakeLeaf {
  viewState: unknown = null
  view: unknown = null
  async setViewState(state: unknown): Promise<void> {
    this.viewState = state
  }
}

/** The workspace's leaves of one view type, and the right sidebar's free leaf. */
export class FakeWorkspace {
  open: FakeLeaf[] = []
  right = new FakeLeaf()
  revealed: FakeLeaf[] = []
  recent: FakeLeaf | null = null
  getMostRecentLeaf(): FakeLeaf | null {
    return this.recent
  }
  onLayoutReady(_callback: () => void): void {}
  getLeavesOfType(_type: string): FakeLeaf[] {
    return this.open
  }
  iterateAllLeaves(callback: (leaf: FakeLeaf) => void): void {
    for (const leaf of this.open) callback(leaf)
  }
  getRightLeaf(_split: boolean): FakeLeaf {
    return this.right
  }
  async revealLeaf(leaf: FakeLeaf): Promise<void> {
    this.revealed.push(leaf)
  }
}

/** The elements Obsidian makes in a view's constructor. Some aren't in Obsidian's type definitions,
 * so TypeScript can't stop a subclass from redeclaring one, which would wipe it. */
export const VIEW_ELEMENTS = ['containerEl', 'headerEl', 'titleContainerEl', 'titleParentEl', 'titleEl', 'iconEl', 'actionsEl', 'contentEl'] as const

/** The elements Obsidian makes in a modal's constructor. */
export const MODAL_ELEMENTS = ['containerEl', 'modalEl', 'bgEl', 'headerEl', 'titleEl', 'closeButtonEl', 'contentEl'] as const

function makeElements(owner: object, names: readonly string[]): void {
  for (const name of names) Object.assign(owner, { [name]: new FakeElement() })
}

export class ItemView {
  readonly leaf: unknown
  constructor(leaf: unknown) {
    this.leaf = leaf
    makeElements(this, VIEW_ELEMENTS)
  }
}

export const MarkdownRenderer = { render: async () => {} }

/** A command as the plugin adds it: a plain callback, or one for the editor. */
export interface FakeCommand {
  id: string
  name: string
  callback?: () => void
  checkCallback?: (checking: boolean) => boolean | void
  editorCallback?: (editor: unknown, view: unknown) => void
  editorCheckCallback?: (checking: boolean, editor: unknown, view: unknown) => boolean | void
}

export class Plugin {
  app: {
    vault: {
      adapter: FileSystemAdapter
      configDir: string
      getFileByPath: (path: string) => unknown
      getMarkdownFiles: () => unknown[]
      cachedRead: (file: unknown) => Promise<string>
    }
    workspace: FakeWorkspace
  } = {
    vault: {
      adapter: new FileSystemAdapter('/Users/dm/Vaults/Zaonus'),
      configDir: '.obsidian',
      getFileByPath: (_path: string) => null,
      getMarkdownFiles: () => [],
      cachedRead: async (_file: unknown) => '',
    },
    workspace: new FakeWorkspace(),
  }
  views = new Map<string, (leaf: unknown) => unknown>()
  ribbon: { icon: string; title: string; callback: () => void }[] = []
  statusBarItems: FakeElement[] = []
  commands: FakeCommand[] = []
  editorExtensions: unknown[] = []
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
  addCommand(command: FakeCommand): void {
    this.commands.push(command)
  }
  cleanups: (() => void)[] = []
  register(cleanup: () => void): void {
    this.cleanups.push(cleanup)
  }
  registerEditorExtension(extension: unknown): void {
    this.editorExtensions.push(extension)
  }
  registerView(type: string, create: (leaf: unknown) => unknown): void {
    this.views.set(type, create)
  }
  addRibbonIcon(icon: string, title: string, callback: () => void): void {
    this.ribbon.push({ icon, title, callback })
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

export class Modal {
  static opened: Modal[] = []
  readonly app: unknown
  constructor(app: unknown) {
    this.app = app
    makeElements(this, MODAL_ELEMENTS)
  }
  open(): void {
    Modal.opened.push(this)
  }
  close(): void {}
}

/** A Markdown view; the plugin checks views against it. */
export class MarkdownView {
  file: { path: string } | null
  editor: { cm?: unknown }
  constructor(file: { path: string } | null = null, cm?: unknown) {
    this.file = file
    this.editor = { cm }
  }
}

export type App = object

export function debounce<T extends unknown[]>(callback: (...args: T) => void): (...args: T) => void {
  return callback
}

export async function requestUrl(_request: unknown): Promise<{ status: number; json: unknown }> {
  throw new Error('requestUrl is not available in tests')
}
