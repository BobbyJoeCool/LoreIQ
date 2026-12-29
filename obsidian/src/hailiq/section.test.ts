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

  /**
   * Answer a GET.
   *
   * @param url - Any address; only its path counts.
   * @returns HailIQ's state, or a copy of the settings, with status 200.
   * @throws Error while `down`, as requestUrl does when nothing answers.
   */
  get = async (url: string) => {
    if (this.down) throw new Error('ECONNREFUSED')
    const isState = new URL(url).pathname === '/api/hailiq'
    return { status: 200, json: isState ? this.state : structuredClone(this.settings) }
  }

  /**
   * Answer a PUT. It's recorded in `puts` at once; then it waits for `hold`, and only then changes
   * the settings.
   *
   * @param url - The address; `puts` keeps it whole when it isn't SERVER's.
   * @param body - The change.
   * @returns The new settings, or a 422 with `refusal` as a returned status, not a throw.
   * @throws Error while `down`, as requestUrl does when nothing answers.
   */
  put = async (url: string, body: unknown) => {
    const path = url.replace(SERVER, '')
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
let address: string
let providerChanged: ReturnType<typeof vi.fn<() => void>>

/** The section, loaded from the server. */
async function shown(): Promise<HailIQSection> {
  const deps: SectionDeps = {
    app: {} as never,
    serverUrl: () => address,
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
  address = SERVER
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

  it.each([
    ['a proxy page', 200, null],
    ['a gateway error', 502, null],
  ])('still shows the choices when HailIQ’s state is %s', async (_what, status, json) => {
    const get = server.get
    server.get = async (url) => (url.endsWith('/api/hailiq') ? { status, json: json as never } : get(url))
    await shown()

    expect(row('HailIQ')!.desc).toContain("LoreIQ couldn't check HailIQ.")
    expect(dropdown('Paid replies').value).toBe('free')
  })

  it('doesn’t call a page that isn’t settings an old LoreIQ', async () => {
    server.get = async () => ({ status: 200, json: null as never })
    await shown()
    expect(row('HailIQ')!.desc).toBe("LoreIQ couldn't load its settings (HTTP 200).")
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
    expect(row('HailIQ')!.button!.disabled).toBe(true)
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

  it('goes to the server the choices came from, whatever the address is now', async () => {
    const section = await shown()
    address = 'http://127.0.0.1:9000'
    dropdown('Paid replies').pick('paid')
    await settle()
    expect(server.puts).toEqual([['/api/hailiq-settings', { paid_replies: 'paid' }]])

    section.forget()
    expect(row('Paid replies')).toBeUndefined()
    expect(row('HailIQ')!.desc).toBe('Checking…')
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
  it('asks with the privacy choice as it is now, not as the page loaded it', async () => {
    await shown()
    server.settings.hailiq.privacy = 'no-train' // changed in the web app
    dropdown('Prep: answered by').pick('hailiq')
    await settle()

    expect(dialog().text).toContain("only providers that don't train on it")
    expect(dropdown('Who may answer').value).toBe('no-train')
  })

  it('asks again when the privacy choice changes while the question is open', async () => {
    server.settings.hailiq.privacy = 'no-train'
    await shown()
    dropdown('Prep: answered by').pick('hailiq')
    await settle()
    const asked = dialog()
    server.settings.hailiq.privacy = 'open'
    asked.confirm.click()
    await settle()

    expect(server.puts).toEqual([])
    const text = asked.modal.contentEl.allText()
    expect(text).toContain('any provider')
    expect(text).toContain('Who may answer was just changed')

    asked.modal.contentEl.children.at(-1)!.children[1].click()
    await settle()
    expect(dropdown('Prep: answered by').value).toBe('hailiq')
  })

  it('doesn’t ask when it was confirmed in the web app meanwhile', async () => {
    await shown()
    server.settings.hailiq.confirmed = true
    dropdown('Live: answered by').pick('hailiq')
    await settle()

    expect(Modal.opened).toHaveLength(0)
    expect(server.puts).toEqual([['/api/model-settings/live', { provider: 'hailiq' }]])
  })

  it('closes the question when the server’s address changes', async () => {
    const section = await shown()
    dropdown('Live: answered by').pick('hailiq')
    await settle()
    const closed = vi.spyOn(dialog().modal, 'onClose')
    section.forget()
    expect(closed).toHaveBeenCalledOnce()
    expect(server.puts).toEqual([])
  })

  it('asks once, for both modes', async () => {
    await shown()
    dropdown('Prep: answered by').pick('hailiq')
    await settle()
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
    await settle()
    dialog().cancel.click()

    expect(server.puts).toEqual([])
    expect(dropdown('Live: answered by').value).toBe('ollama')
    expect(providerChanged).not.toHaveBeenCalled()
  })

  it('can’t be cancelled while it’s being saved', async () => {
    await shown()
    dropdown('Live: answered by').pick('hailiq')
    await settle()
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
    await settle()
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
