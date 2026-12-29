// A stand-in for the `obsidian` module, which only exists inside Obsidian. Tests import the
// plugin's modules through it; it has just enough for them to load and for main.ts to run.

/** Obsidian's additions to HTMLElement that the plugin uses, on a plain object. */
export class FakeElement {
  text = ''
  disabled = false
  children: FakeElement[] = []
  /** The settings drawn in this element, in order. */
  settings: Setting[] = []
  empty(): void {
    this.children = []
    this.settings = []
  }
  createEl(_tag: string, options: { text?: string; cls?: string } = {}): FakeElement {
    const child = new FakeElement()
    child.text = options.text ?? ''
    if (options.cls) child.addClass(options.cls)
    this.children.push(child)
    return child
  }
  /**
   * Add a span, as Obsidian's createSpan does, but with only the options the plugin uses.
   *
   * @param options - Its text and CSS class; any other option is ignored.
   * @returns The new span, already added.
   */
  createSpan(options: { text?: string; cls?: string } = {}): FakeElement {
    return this.createEl('span', options)
  }
  createDiv(options: { text?: string; cls?: string } = {}): FakeElement {
    return this.createEl('div', options)
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener)
  }
  /** Every text in this element, for finding one wherever it's drawn. */
  allText(): string {
    return [this.text, ...this.children.map((child) => child.allText())].join(' ')
  }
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

/** A dropdown that keeps its options; `pick` chooses one as the DM would. */
export class FakeDropdown {
  options = new Map<string, string>()
  value = ''
  disabled = false
  focused = false
  selectEl = { focus: () => void (this.focused = true) }
  private listener: (value: string) => void = () => {}
  addOption(value: string, label: string): this {
    this.options.set(value, label)
    return this
  }
  setValue(value: string): this {
    this.value = value
    return this
  }
  setDisabled(disabled: boolean): this {
    this.disabled = disabled
    return this
  }
  onChange(listener: (value: string) => void): this {
    this.listener = listener
    return this
  }
  pick(value: string): void {
    this.value = value
    this.listener(value)
  }
}

/** A button that keeps its text; `click` presses it. */
export class FakeButton {
  text = ''
  disabled = false
  setDisabled(disabled: boolean): this {
    this.disabled = disabled
    return this
  }
  click: () => void = () => {}
  setButtonText(text: string): this {
    this.text = text
    return this
  }
  onClick(listener: () => void): this {
    this.click = listener
    return this
  }
}

/** One row of a settings page, recorded on the element it's drawn in. */
export class Setting {
  name = ''
  desc = ''
  dropdown: FakeDropdown | null = null
  button: FakeButton | null = null
  constructor(containerEl: FakeElement) {
    containerEl.settings.push(this)
  }
  setName(name: string): this {
    this.name = name
    return this
  }
  setDesc(desc: string): this {
    this.desc = desc
    return this
  }
  setHeading(): this {
    return this
  }
  addDropdown(build: (dropdown: FakeDropdown) => void): this {
    this.dropdown = new FakeDropdown()
    build(this.dropdown)
    return this
  }
  addButton(build: (button: FakeButton) => void): this {
    this.button = new FakeButton()
    build(this.button)
    return this
  }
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
  setTitle(_title: string): void {}
  onOpen(): void {}
  onClose(): void {}
  open(): void {
    Modal.opened.push(this)
  }
  close(): void {
    this.onClose()
  }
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
