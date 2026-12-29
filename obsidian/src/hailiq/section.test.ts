// Unit tests for the HailIQ part of the settings page: loading, saving, the confirmation, and each
// state where there's nothing to change.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeElement, Modal, type Setting } from '../../test/obsidian'
import { HailIQSection, type SectionDeps } from './section'
import type { HailIQState, ModelSettings } from './settings'

const SERVER = 'http://127.0.0.1:8000'
const OK: HailIQState = { state: 'ok', message: null, aliases: ['fast', 'smart'] }

/** A LoreIQ server's settings, kept like the real one keeps them. */
class Server {
  settings = {
    live: { provider: 'ollama', alias: 'fast' },
    prep: { provider: 'ollama', alias: 'smart' },
    hailiq: { ready: true, confirmed: false, paid_replies: 'free', privacy: 'open' },
  }
  state: HailIQState = OK
  down = false
  /** When set, every PUT is refused with this message. */
  refusal: string | null = null
  /** When set, PUTs wait for it. */
  hold: Promise<void> | null = null
  puts: [path: string, body: unknown][] = []

  get = async (url: string) => {
    if (this.down) throw new Error('ECONNREFUSED')
    const path = url.slice(SERVER.length)
    return { status: 200, json: path === '/api/hailiq' ? this.state : structuredClone(this.settings) }
  }

  put = async (url: string, body: unknown) => {
    const path = url.slice(SERVER.length)
    this.puts.push([path, body])
    await this.hold
    if (this.down) throw new Error('ECONNREFUSED')
    if (this.refusal) return { status: 422, json: { detail: { code: 'x', message: this.refusal } } }
    const change = { ...(body as Record<string, unknown>) }
    if (change.confirm_hailiq) this.settings.hailiq.confirmed = true
    delete change.confirm_hailiq
    const mode = path.match(/model-settings\/(live|prep)$/)?.[1] as 'live' | 'prep' | undefined
    Object.assign(mode ? this.settings[mode] : this.settings.hailiq, change)
    return { status: 200, json: structuredClone(this.settings) }
  }
}

let server: Server
let el: FakeElement
let providerChanged: ReturnType<typeof vi.fn<() => void>>

/** The section, loaded from the server. */
async function shown(): Promise<HailIQSection> {
  const deps: SectionDeps = {
    app: {} as never,
    serverUrl: () => SERVER,
    get: server.get,
    put: server.put,
    onProviderChange: providerChanged,
  }
  const section = new HailIQSection(el as unknown as HTMLElement, deps)
  await section.load()
  return section
}

/** The row with this name, if it's on the page. */
const row = (name: string): Setting | undefined => el.settings.find((setting) => setting.name === name)
/** The dropdown of the row with this name. */
const dropdown = (name: string) => row(name)!.dropdown!
/** Let the requests a pick started finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve))

/** The confirmation on screen, drawn. */
function dialog() {
  const modal = Modal.opened.at(-1)! as Modal & { contentEl: FakeElement }
  modal.onOpen()
  const buttons = modal.contentEl.children.at(-1)!.children
  return {
    modal,
    text: modal.contentEl.allText(),
    cancel: buttons[0],
    confirm: buttons[1],
    problem: modal.contentEl.children.at(-2)!,
  }
}

beforeEach(() => {
  server = new Server()
  el = new FakeElement()
  providerChanged = vi.fn<() => void>()
  Modal.opened.length = 0
})

describe('the HailIQ section', () => {
  it('shows the server’s choices, changed in the web app or not', async () => {
    server.settings.hailiq = { ready: true, confirmed: true, paid_replies: 'free-first', privacy: 'no-train' }
    server.settings.live = { provider: 'hailiq', alias: 'smart' }
    await shown()

    expect(row('HailIQ')!.desc).toContain('Set up, and answering.')
    expect(dropdown('Live: answered by').value).toBe('hailiq')
    expect(dropdown('Live: HailIQ alias').value).toBe('smart')
    expect(dropdown('Prep: answered by').value).toBe('ollama')
    expect(row('Prep: HailIQ alias')).toBeUndefined()
    expect(dropdown('Paid replies').value).toBe('free-first')
    expect(row('Paid replies')!.desc).toContain('costs money')
    expect(dropdown('Who may answer').value).toBe('no-train')
    expect(row('Who may answer')!.desc).toContain("don't train")
  })

  it('says it’s checking until LoreIQ answers', () => {
    void shown()
    expect(row('HailIQ')!.desc).toBe('Checking…')
  })

  it('says so when LoreIQ isn’t running, and Check again recovers', async () => {
    server.down = true
    await shown()
    expect(row('HailIQ')!.desc).toContain("LoreIQ isn't running at http://127.0.0.1:8000")
    expect(el.settings).toHaveLength(1)

    server.down = false
    row('HailIQ')!.button!.click()
    await settle()
    expect(row('Paid replies')).toBeDefined()
  })

  it('says how to set HailIQ up when it isn’t', async () => {
    server.settings.hailiq.ready = false
    server.state = { state: 'not_set_up', message: null, aliases: [] }
    await shown()

    expect(row('HailIQ')!.desc).toContain('Add HAILIQ_BASE_URL and HAILIQ_KEY to .env')
    expect(el.settings).toHaveLength(1)
  })

  it('says when LoreIQ is too old to have these settings', async () => {
    delete (server.settings as Partial<Server['settings']>).hailiq
    await shown()
    expect(row('HailIQ')!.desc).toContain('Update it to 1.2 or later')
  })

  it('warns while HailIQ can’t be reached, and fixes the alias', async () => {
    server.settings.hailiq.confirmed = true
    server.settings.prep.provider = 'hailiq'
    server.state = { state: 'unavailable', message: "Can't reach HailIQ.", aliases: [] }
    await shown()

    expect(row('HailIQ')!.desc).toBe(
      "Can't reach HailIQ. Until that's fixed, Ollama answers for any mode set to HailIQ.",
    )
    expect(dropdown('Prep: HailIQ alias').disabled).toBe(true)
    expect([...dropdown('Prep: HailIQ alias').options.keys()]).toEqual(['smart'])
    expect(dropdown('Live: answered by').disabled).toBe(false)
  })

  it('flags an alias HailIQ no longer has', async () => {
    server.settings.hailiq.confirmed = true
    server.settings.prep = { provider: 'hailiq', alias: 'cheap' }
    await shown()

    expect(row('Prep: HailIQ alias')!.desc).toContain('HailIQ has no alias "cheap"')
    expect(dropdown('Prep: HailIQ alias').options.get('cheap')).toBe('cheap (not in HailIQ)')
  })

  it('drops a load the page no longer wants', async () => {
    const section = await shown()
    const loading = section.load()
    section.dispose()
    await loading
    expect(row('HailIQ')!.desc).toBe('Checking…')
  })
})

describe('changing a choice', () => {
  it('saves paid replies, privacy and the alias on the server, keeping the focus', async () => {
    server.settings.hailiq.confirmed = true
    server.settings.prep.provider = 'hailiq'
    await shown()

    dropdown('Paid replies').pick('paid')
    expect(dropdown('Who may answer').disabled).toBe(true)
    await settle()
    expect(row('Paid replies')!.desc).toContain('every reply can cost money')
    expect(dropdown('Paid replies').focused).toBe(true)
    dropdown('Who may answer').pick('no-train')
    await settle()
    dropdown('Prep: HailIQ alias').pick('fast')
    await settle()

    expect(server.puts).toEqual([
      ['/api/hailiq-settings', { paid_replies: 'paid' }],
      ['/api/hailiq-settings', { privacy: 'no-train' }],
      ['/api/model-settings/prep', { alias: 'fast' }],
    ])
    expect(providerChanged).not.toHaveBeenCalled()
  })

  it('shows why a change wasn’t saved, and the choice as it still is', async () => {
    await shown()
    server.refusal = 'Only the Mac may change settings.'
    dropdown('Paid replies').pick('paid')
    await settle()

    expect(el.allText()).toContain("Couldn't save: Only the Mac may change settings.")
    expect(dropdown('Paid replies').value).toBe('free')
    expect(dropdown('Paid replies').disabled).toBe(false)

    server.refusal = null
    server.down = true
    dropdown('Paid replies').pick('paid')
    await settle()
    expect(el.allText()).toContain("Couldn't save: LoreIQ isn't answering.")
  })

  it('goes back to Ollama without asking, and checks the connection again', async () => {
    server.settings.hailiq.confirmed = true
    server.settings.prep.provider = 'hailiq'
    await shown()
    dropdown('Prep: answered by').pick('ollama')
    await settle()

    expect(server.puts).toEqual([['/api/model-settings/prep', { provider: 'ollama' }]])
    expect(row('Prep: HailIQ alias')).toBeUndefined()
    expect(providerChanged).toHaveBeenCalledOnce()
    expect(Modal.opened).toHaveLength(0)
  })
})

describe('turning HailIQ on the first time', () => {
  it('asks once, for both modes', async () => {
    await shown()
    dropdown('Prep: answered by').pick('hailiq')
    expect(server.puts).toEqual([])
    const asked = dialog()
    expect(asked.text).toContain('That includes DM-only notes.')
    expect(asked.text).toContain('any provider')
    asked.confirm.click()
    await settle()

    expect(server.puts).toEqual([
      ['/api/model-settings/prep', { provider: 'hailiq', confirm_hailiq: true }],
    ])
    expect(dropdown('Prep: answered by').value).toBe('hailiq')
    expect(providerChanged).toHaveBeenCalledOnce()

    dropdown('Live: answered by').pick('hailiq')
    await settle()
    expect(Modal.opened).toHaveLength(1)
    expect(server.puts.at(-1)).toEqual(['/api/model-settings/live', { provider: 'hailiq' }])
  })

  it('changes nothing when it’s cancelled', async () => {
    await shown()
    dropdown('Live: answered by').pick('hailiq')
    dialog().cancel.click()

    expect(server.puts).toEqual([])
    expect(dropdown('Live: answered by').value).toBe('ollama')
    expect(providerChanged).not.toHaveBeenCalled()
  })

  it('can’t be cancelled while it’s being saved', async () => {
    await shown()
    dropdown('Live: answered by').pick('hailiq')
    const asked = dialog()
    let release = () => {}
    server.hold = new Promise((resolve) => (release = resolve))
    const closed = vi.spyOn(asked.modal, 'onClose')

    asked.confirm.click()
    expect(asked.cancel.disabled).toBe(true)
    asked.modal.close() // Escape and the X
    expect(closed).not.toHaveBeenCalled()

    release()
    await settle()
    expect(closed).toHaveBeenCalledOnce()
    expect(dropdown('Live: answered by').value).toBe('hailiq')
  })

  it('stays open with the reason when it isn’t saved', async () => {
    await shown()
    dropdown('Live: answered by').pick('hailiq')
    const asked = dialog()
    server.refusal = 'No.'
    asked.confirm.click()
    await settle()

    expect(asked.problem.text).toBe("Couldn't save: No.")
    expect(asked.confirm.disabled).toBe(false)
    asked.cancel.click()
    expect(dropdown('Live: answered by').value).toBe('ollama')
  })
})

describe('the settings a real server sends', () => {
  it('have the fields this test’s server does', () => {
    // Fails to compile if the API's names drift from the ones above.
    const names: (keyof ModelSettings['hailiq'])[] = ['ready', 'confirmed', 'paid_replies', 'privacy']
    expect(Object.keys(new Server().settings.hailiq)).toEqual(names)
  })
})
