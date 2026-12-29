import * as obsidian from 'obsidian'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type FakeCommand,
  FakeElement,
  FakeLeaf,
  type FakeWorkspace,
  Modal,
  MarkdownView as FakeMarkdownView,
  notices,
  SuggestModal,
} from '../test/obsidian'
import type { CampaignPicker } from './campaignPicker'
import LoreIQPlugin, { quickButtons } from './main'

const READY = [
  ['/api/health', 200, { status: 'ok', version: '1.1.0' }],
  [
    '/api/status',
    200,
    {
      ollama: {
        reachable: true,
        url: '',
        prep_model: 'p',
        prep_model_installed: true,
        live_model: 'l',
        live_model_installed: true,
        embed_model: 'e',
        embed_model_installed: true,
      },
    },
  ],
  [
    '/api/pack',
    200,
    {
      quick_buttons: [
        { id: 'npc', label: 'NPC', icon: '🧑' },
        { id: 'rumor', label: 'Rumor', icon: '👂' },
      ],
    },
  ],
] as const

function campaigns(...names: string[]) {
  return names.map((name, i) => ({ id: i + 1, name, lore_count: 0 }))
}

/** requestUrl answering like a LoreIQ server with these campaigns for the vault. */
function serve(found: unknown[] | null) {
  return vi.spyOn(obsidian, 'requestUrl').mockImplementation((async (request: { url: string }) => {
    const path = new URL(request.url).pathname
    if (found === null) throw new Error('ECONNREFUSED')
    if (path === '/api/campaigns/for-vault') return { status: 200, json: found }
    const answer = READY.find(([p]) => p === path)
    return { status: answer![1], json: answer![2] }
  }) as never)
}

/** A fragment with Obsidian's createSpan and createEl, which tests can read back. */
class FakeFragment {
  parts: { tag: string; text: string; listeners: Map<string, () => void> }[] = []
  createSpan({ text }: { text: string }) {
    this.parts.push({ tag: 'span', text, listeners: new Map() })
  }
  createEl(tag: string, { text }: { text: string }) {
    const part = { tag, text, listeners: new Map<string, () => void>() }
    this.parts.push(part)
    return { addEventListener: (type: string, fn: () => void) => part.listeners.set(type, fn) }
  }
}

async function loaded(saved: unknown = null): Promise<LoreIQPlugin> {
  const p = new (LoreIQPlugin as unknown as new () => LoreIQPlugin)()
  vi.spyOn(p, 'loadData').mockResolvedValue(saved)
  await p.onload()
  return p
}

const commandsOf = (p: LoreIQPlugin) => (p as unknown as { commands: FakeCommand[] }).commands
const command = (p: LoreIQPlugin, id: string) => commandsOf(p).find((c) => c.id === id)!

const statusBar = (p: LoreIQPlugin) =>
  (p as unknown as { statusBarItems: FakeElement[] }).statusBarItems[0]

beforeEach(() => {
  notices.length = 0
  SuggestModal.opened.length = 0
  Modal.opened.length = 0
  vi.stubGlobal('document', { createDocumentFragment: () => new FakeFragment() })
  vi.stubGlobal('window', { open: vi.fn() })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('LoreIQPlugin', () => {
  it('loads saved settings, falling back to the default', async () => {
    serve([])
    const p = await loaded({ serverUrl: 'http://localhost:9000/' })
    expect(p.settings).toEqual({ serverUrl: 'http://localhost:9000', campaignId: null, useOpenNote: true })
  })

  it('sends a setting as a JSON PUT, and reads an answer that isn’t JSON as null', async () => {
    const p = await loaded()
    const send = vi.spyOn(obsidian, 'requestUrl').mockImplementation((async () => ({
      status: 502,
      get json() {
        throw new SyntaxError('not JSON')
      },
    })) as never)

    const answer = await p.putJson('http://127.0.0.1:8000/api/hailiq-settings', { privacy: 'open' })

    expect(answer).toEqual({ status: 502, json: null })
    expect(send).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:8000/api/hailiq-settings',
      method: 'PUT',
      contentType: 'application/json',
      body: '{"privacy":"open"}',
      throw: false,
    })
  })

  it('adds the status bar item and the commands', async () => {
    const p = await loaded()

    expect(statusBar(p).text).toBe('LoreIQ: checking…')
    expect(statusBar(p).classes).toContain('mod-clickable')
    expect(commandsOf(p).map((c) => c.id)).toEqual([
      'check-connection',
      'choose-campaign',
      'open-chat',
      'ask-about-selection',
      'continue-here',
      'suggest-edit',
      'fill-template',
      'stop-writing',
    ])
    expect((p as unknown as { editorExtensions: unknown[] }).editorExtensions).toHaveLength(1)
  })

  it('edits the note in the pane the DM was last in when it is open in two', async () => {
    serve(campaigns('Zaonus'))
    const p = await loaded()
    await p.refresh()
    const note = { path: 'People/Borin Ironhand.md', basename: 'Borin Ironhand' }
    const [older, recent] = [new FakeLeaf(), new FakeLeaf()]
    older.view = new FakeMarkdownView(note, 'older editor')
    recent.view = new FakeMarkdownView(note, 'recent editor')
    const workspace = p.app.workspace as unknown as FakeWorkspace
    workspace.open = [older, recent]
    workspace.recent = recent
    vi.spyOn(p.app.vault, 'getFileByPath').mockReturnValue(note as never)
    const suggest = vi.spyOn(p, 'suggestEdit').mockReturnValue(true)

    expect(p.editNote(note.path, 'add a rumor')).toBe(true)
    expect(suggest).toHaveBeenCalledWith('recent editor', note, 'add a rumor')

    workspace.recent = null
    p.editNote(note.path, 'add a rumor')
    expect(suggest).toHaveBeenLastCalledWith('older editor', note, 'add a rumor')
  })

  it("won't edit a note from the chat panel unless it's open in an editor", async () => {
    serve(campaigns('Zaonus'))
    const p = await loaded()
    await p.refresh()
    const note = { path: 'People/Borin Ironhand.md', basename: 'Borin Ironhand' }

    expect(p.editNote('People/Gone.md', 'add a rumor')).toBe(false)
    vi.spyOn(p.app.vault, 'getFileByPath').mockReturnValue(note as never)
    expect(p.editNote(note.path, 'add a rumor')).toBe(false)
    expect(notices.map((n) => n.message)).toEqual([
      'Open the note in the editor to edit it.',
      'Open the note in the editor to edit it.',
    ])
  })

  describe('filling out a note from its template', () => {
    const PERSON = '---\ntags: NPC\n---\n**Race:**\n\n### Description\n\n### Backstory\n'
    const files: Record<string, string> = {
      'Templates/Person.md': PERSON,
      'Templates/Place.md': '### Climate\n\n### People\n\n### History\n',
      'Templates/Guides/Person.md': 'Description: looks. Backstory: where from.',
    }
    const file = (path: string) => ({ path, basename: path.split('/').pop()!.replace(/\.md$/, '') })
    const editor = (text: string) => ({ state: { doc: { toString: () => text } } }) as never

    /** A plugin with LoreIQ ready, the vault's templates, and fetch recording what was sent. */
    async function filling(have: Record<string, string> = files) {
      serve(campaigns('Zaonus'))
      const p = await loaded()
      await p.refresh()
      const vault = p.app.vault
      vi.spyOn(vault.adapter, 'read').mockResolvedValue('{"folder":"Templates"}')
      vi.spyOn(vault, 'getMarkdownFiles').mockReturnValue(Object.keys(have).map(file) as never)
      vi.spyOn(vault, 'getFileByPath').mockImplementation((path) => (path in have ? file(path) : null) as never)
      vi.spyOn(vault, 'cachedRead').mockImplementation(async (f) => have[(f as { path: string }).path])
      const sent: Record<string, unknown>[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: { body: string }) => {
          sent.push(JSON.parse(init.body))
          return new Response('{"type":"done"}\n', { status: 200 })
        }),
      )
      return { p, sent }
    }

    /** Press Fill in the dialog that opened, with what the DM typed in its box. */
    async function pressFill(instruction = '') {
      await vi.waitFor(() => expect(Modal.opened).toHaveLength(1))
      const [dialog] = Modal.opened as unknown as { flow: { submit(request: string): Promise<void> } }[]
      await dialog.flow.submit(instruction)
    }

    it('fills from the template the frontmatter names, with its guide and the open parts', async () => {
      const { p, sent } = await filling()
      const note = '---\ntemplate: Person\n---\n**Race:** Dwarf\n\n### Description\n\n### Backstory\nFrom the hills.\n'

      expect(await p.fillTemplate(editor(note), file('People/Borin.md') as never)).toBe(true)
      await vi.waitFor(() => expect(Modal.opened).toHaveLength(1))
      expect(sent).toEqual([])
      await pressFill()
      await vi.waitFor(() => expect(sent).toHaveLength(1))

      expect(sent[0]).toEqual({
        note,
        template: 'Person',
        guide: 'Description: looks. Backstory: where from.',
        open: ['### Description'],
        focus_file: 'People/Borin.md',
      })
    })

    it("matches the template by headings when the frontmatter doesn't name one it knows", async () => {
      const { p, sent } = await filling()
      const note = '---\ntemplate: Gone\n---\n### Climate\nWet.\n\n### People\n\n### History\n'

      await p.fillTemplate(editor(note), file('Places/Brinemoor.md') as never)
      await pressFill()
      await vi.waitFor(() => expect(sent).toHaveLength(1))

      expect(sent[0]).toMatchObject({ template: 'Place', guide: null, open: ['### People', '### History'] })
      expect(notices.map((n) => n.message)).toContain(
        'No guide for Place at Templates/Guides/Place.md: filling from its headings.',
      )
    })

    it('waits for the DM to press Fill, so an extra instruction can go with it', async () => {
      const { p, sent } = await filling()
      const note = '---\ntemplate: Person\n---\n**Race:**\n\n### Description\n\n### Backstory\n'

      await p.fillTemplate(editor(note), file('People/Borin.md') as never)
      await pressFill('make her a smuggler')
      await vi.waitFor(() => expect(sent).toHaveLength(1))

      expect(sent[0]).toMatchObject({ template: 'Person', request: 'make her a smuggler' })
    })

    it('asks the DM which template when nothing matches', async () => {
      const { p, sent } = await filling()

      expect(await p.fillTemplate(editor('# Odd note\n## Bits\n'), file('Misc/Odd.md') as never)).toBe(true)

      expect(SuggestModal.opened).toHaveLength(1)
      expect(sent).toEqual([])
    })

    it('says so when every part already has text', async () => {
      const { p, sent } = await filling()
      const note = '---\ntemplate: Person\n---\n**Race:** Dwarf\n### Description\nBroad.\n### Backstory\nHills.\n'

      await p.fillTemplate(editor(note), file('People/Borin.md') as never)

      await vi.waitFor(() =>
        expect(notices.map((n) => n.message)).toContain('Nothing to fill in Borin: every heading and field has text.'),
      )
      expect(sent).toEqual([])
    })

    it('says so when the vault has no templates', async () => {
      const { p } = await filling({})

      expect(await p.fillTemplate(editor('### Description\n'), file('People/Borin.md') as never)).toBe(false)
      expect(notices.map((n) => n.message)).toEqual([
        'No templates found in Templates. Set the folder in Settings → Templates.',
      ])
    })

    it("won't fill a note from the chat panel unless it's open in an editor", async () => {
      const { p } = await filling()

      p.fillNote('People/Gone.md')
      expect(notices.map((n) => n.message)).toEqual(['Open the note in the editor to fill it out.'])
    })
  })

  it('settles a reply still writing when the plugin unloads', async () => {
    const p = await loaded()
    const dispose = vi.spyOn(p.writer, 'dispose')

    for (const cleanup of (p as unknown as { cleanups: (() => void)[] }).cleanups) cleanup()

    expect(dispose).toHaveBeenCalled()
  })

  it("adds a command for each of the pack's quick buttons once LoreIQ answers, each only once", async () => {
    serve(campaigns('Zaonus'))
    const p = await loaded()

    await p.refresh()
    await vi.waitFor(() => expect(command(p, 'quick-rumor')).toBeDefined())
    await p.refresh()
    await p.addQuickCommands()

    const quick = commandsOf(p).filter((c) => c.id.startsWith('quick-'))
    expect(quick.map((c) => [c.id, c.name])).toEqual([
      ['quick-npc', 'Quick button: NPC'],
      ['quick-rumor', 'Quick button: Rumor'],
    ])
    expect(quick.every((c) => typeof c.editorCallback === 'function')).toBe(true)
  })

  it("adds no quick button commands while LoreIQ isn't running", async () => {
    serve(null)
    const p = await loaded()

    await p.refresh()

    expect(commandsOf(p).some((c) => c.id.startsWith('quick-'))).toBe(false)
  })

  it('offers Ask about the selection only when text is selected', async () => {
    const p = await loaded()
    const ask = command(p, 'ask-about-selection')

    expect(ask.editorCheckCallback!(true, { getSelection: () => '  ' }, {})).toBe(false)
    expect(ask.editorCheckCallback!(true, { getSelection: () => 'Borin' }, {})).toBe(true)
  })

  it('offers Stop writing only while LoreIQ is writing', async () => {
    const p = await loaded()

    expect(command(p, 'stop-writing').checkCallback!(true)).toBe(false)
  })

  it('opens the chat panel in the right sidebar, or reveals the one already open', async () => {
    const p = await loaded()
    const workspace = p.app.workspace as unknown as FakeWorkspace
    const plugin = p as unknown as { views: Map<string, unknown>; ribbon: { title: string }[] }
    expect(plugin.views.has('loreiq-chat')).toBe(true)
    expect(plugin.ribbon.map((r) => r.title)).toEqual(['Open LoreIQ chat'])

    await p.openChat()
    expect(workspace.right.viewState).toEqual({ type: 'loreiq-chat', active: true })
    expect(workspace.revealed).toEqual([workspace.right])

    const already = new FakeLeaf()
    workspace.open = [already]
    await p.openChat()
    expect(already.viewState).toBeNull()
    expect(workspace.revealed.at(-1)).toBe(already)
  })

  it('tells listeners each check\'s result until they stop listening', async () => {
    serve(campaigns('Zaonus'))
    const p = await loaded()
    const seen: string[] = []
    const stop = p.onConnectionChange((connection) => seen.push(connection.kind))

    await p.refresh()
    stop()
    await p.refresh()

    expect(seen).toEqual(['ready'])
  })

  it('shows the campaign for this vault after a check', async () => {
    const request = serve(campaigns('Zaonus'))
    const p = await loaded()

    await p.refresh()

    expect(statusBar(p).text).toBe('LoreIQ: Zaonus')
    expect(statusBar(p).attributes.get('aria-label')).toBe('Connected to LoreIQ: Zaonus.')
    const lookup = request.mock.calls
      .map(([r]) => (r as { url: string }).url)
      .find((url) => url.includes('for-vault'))!
    expect(new URL(lookup).searchParams.get('path')).toBe('/Users/dm/Vaults/Zaonus')
  })

  it('checks again on a click and says what it found', async () => {
    serve(null)
    const p = await loaded()

    await p.checkAndExplain()

    expect(statusBar(p).text).toBe('LoreIQ: not running')
    const [{ message, duration }] = notices
    expect((message as FakeFragment).parts.map((part) => part.text)).toEqual([
      "LoreIQ isn't running at http://127.0.0.1:8000. Start it with npm start in the LoreIQ folder.",
    ])
    expect(duration).toBe(10_000)
  })

  it('offers to open LoreIQ when no campaign uses this vault', async () => {
    serve([])
    const p = await loaded()

    await p.checkAndExplain()

    const parts = (notices[0].message as FakeFragment).parts
    expect(parts[1]).toMatchObject({ tag: 'button', text: 'Open LoreIQ' })
    parts[1].listeners.get('click')!()
    expect(window.open).toHaveBeenCalledWith('http://127.0.0.1:8000/campaigns')
  })

  it('asks which campaign when several use the vault, and remembers the choice', async () => {
    serve(campaigns('Zaonus', 'Zaonus (test)'))
    const p = await loaded()
    const save = vi.spyOn(p, 'saveData')

    await p.checkAndExplain()

    expect(notices).toEqual([])
    const [picker] = SuggestModal.opened as unknown as CampaignPicker[]
    expect(picker.getSuggestions('').map((c) => c.name)).toEqual(['Zaonus', 'Zaonus (test)'])
    picker.onChooseSuggestion({ id: 2, name: 'Zaonus (test)' })
    await vi.waitFor(() => expect(statusBar(p).text).toBe('LoreIQ: Zaonus (test)'))
    expect(p.settings.campaignId).toBe(2)
    expect(save).toHaveBeenCalledWith({ serverUrl: 'http://127.0.0.1:8000', campaignId: 2, useOpenNote: true })
  })

  it('lets the DM switch campaigns after one was remembered', async () => {
    serve(campaigns('Zaonus', 'Zaonus (test)'))
    const p = await loaded({ campaignId: 2 })
    await p.refresh()
    expect(statusBar(p).text).toBe('LoreIQ: Zaonus (test)')

    await p.chooseCampaign()

    const [picker] = SuggestModal.opened as unknown as CampaignPicker[]
    expect(picker.getSuggestions('').map((c) => c.id)).toEqual([1, 2])
    picker.onChooseSuggestion({ id: 1, name: 'Zaonus' })
    await vi.waitFor(() => expect(statusBar(p).text).toBe('LoreIQ: Zaonus'))
    expect(p.settings.campaignId).toBe(1)
  })

  it('shows the newest check when an older one finishes last', async () => {
    let finishOld!: (value: unknown) => void
    vi.spyOn(obsidian, 'requestUrl').mockImplementation((async (request: { url: string }) => {
      const url = new URL(request.url)
      // The old address answers its health check only once the new check is done.
      if (url.port === '8000' && url.pathname === '/api/health') {
        await new Promise((resolve) => (finishOld = resolve))
      }
      if (url.pathname === '/api/campaigns/for-vault') {
        return { status: 200, json: campaigns(url.port === '8000' ? 'Old' : 'New') }
      }
      const answer = READY.find(([path]) => path === url.pathname)
      return { status: answer![1], json: answer![2] }
    }) as never)
    const p = await loaded()

    const old = p.refresh()
    p.settings.serverUrl = 'http://127.0.0.1:9000'
    const newest = await p.refresh()
    finishOld(undefined)
    const overtaken = await old

    expect(newest).toMatchObject({ kind: 'ready', campaign: { name: 'New' } })
    expect(overtaken).toBe(newest)
    expect(p.connection).toBe(newest)
    expect(statusBar(p).text).toBe('LoreIQ: New')
  })

  it('says only one campaign uses the vault when asked to choose', async () => {
    serve(campaigns('Zaonus'))
    const p = await loaded()

    await p.chooseCampaign()

    expect(SuggestModal.opened).toEqual([])
    expect(notices[0].message).toBe('Only Zaonus uses this vault.')
  })

  it('getJson returns the status and JSON without throwing on an error status', async () => {
    const request = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValue({ status: 503, json: { detail: 'down' } } as never)
    const p = await loaded()
    expect(await p.getJson('http://x/api/health')).toEqual({
      status: 503,
      json: { detail: 'down' },
    })
    expect(request).toHaveBeenCalledWith({ url: 'http://x/api/health', method: 'GET', throw: false })
  })

  it('getJson returns null JSON when the body is not JSON', async () => {
    const response = {
      status: 200,
      get json(): unknown {
        throw new SyntaxError('Unexpected token <')
      },
    }
    vi.spyOn(obsidian, 'requestUrl').mockResolvedValue(response as never)
    const p = await loaded()
    expect(await p.getJson('http://x/')).toEqual({ status: 200, json: null })
  })
})

describe('quickButtons', () => {
  it("reads the pack's buttons", () => {
    expect(quickButtons({ status: 200, json: { quick_buttons: [{ id: 'npc', label: 'NPC', icon: '' }] } })).toEqual([
      { id: 'npc', label: 'NPC', icon: '' },
    ])
  })

  it.each([
    [{ status: 503, json: null }],
    [{ status: 200, json: null }],
    [{ status: 200, json: { quick_buttons: 'npc' } }],
    [{ status: 200, json: { quick_buttons: [{ id: 3 }, null] } }],
  ])('has none for %j', (response) => {
    expect(quickButtons(response)).toEqual([])
  })
})
