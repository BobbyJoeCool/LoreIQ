// Unit tests for the vault panel: connecting, importing, re-scanning and disconnecting.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VAULT_IDLE_POLL_MS, VAULT_POLL_MS } from '../api/queries'
import { campaign, entry, fakeApi, MISSING_FOLDER, noVault, progress } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const ZAONUS = '/Users/bob/Vaults/Zaonus'
const panel = () => screen.findByRole('region', { name: 'Obsidian vault' })
const vaultEntry = (id: number, name: string, file = `People/${name}.md`) =>
  entry(id, 1, name, { source: 'vault', vault_file: file, file_modified_at: '2026-12-04T09:00:00.000Z' })

/** A campaign whose vault holds `count` imported entries, its last import done. */
function connected(count = 2) {
  const api = fakeApi(
    [campaign(1, 'Zaonus')],
    Array.from({ length: count }, (_, n) => vaultEntry(n + 1, `Note ${n + 1}`)),
  )
  api.vaults.set(1, {
    ...noVault(),
    path: ZAONUS,
    entry_count: count,
    last_import: { finished_at: '2026-12-04T09:30:00.000Z', notes: count, skipped: 3, warnings: 1 },
    progress: progress({
      state: 'done',
      finished_at: '2026-12-04T09:30:00.000Z',
      total: count,
      read: count,
      added: count,
      warnings: [{ path: 'Locations/Broken.md', message: 'frontmatter is not valid YAML' }],
      skipped: [{ path: 'Templates/', reason: 'skipped folder' }],
      waiting: ['People/Hollis Crane.md'],
    }),
  })
  return api
}

describe('the vault panel', () => {
  it('offers to connect a vault when there is none', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore')

    const region = await panel()
    expect(within(region).getByText(/Import your campaign notes/)).toBeInTheDocument()
    expect(within(region).getByRole('button', { name: 'Connect a vault' })).toBeInTheDocument()
  })

  it('connects a folder, with excludes, and shows the import starting', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Connect a vault' }))
    await user.type(screen.getByRole('textbox', { name: 'Vault folder' }), ` ${ZAONUS} `)
    await user.type(screen.getByRole('textbox', { name: 'Leave out (optional)' }), 'Drafts/*\n\n Old/ ')
    await user.click(screen.getByRole('button', { name: 'Connect' }))

    expect(await screen.findByText('Vault: Zaonus')).toBeInTheDocument()
    expect(screen.getByText('Looking for notes…')).toBeInTheDocument()
    expect(api.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      path: ZAONUS,
      excludes: ['Drafts/*', 'Old/'],
    })
  })

  it("shows the server's reason when the folder isn't a vault, and keeps the form", async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Connect a vault' }))
    await user.type(screen.getByRole('textbox', { name: 'Vault folder' }), MISSING_FOLDER)
    await user.click(screen.getByRole('button', { name: 'Connect' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(`There's no folder at ${MISSING_FOLDER}.`)
    expect(screen.getByRole('textbox', { name: 'Vault folder' })).toHaveValue(MISSING_FOLDER)
  })

  it('asks for a path instead of sending a blank one', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Connect a vault' }))
    await user.click(screen.getByRole('button', { name: 'Connect' }))

    expect(screen.getByRole('alert')).toHaveTextContent("Paste the vault folder's path.")
    expect(api.calls.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('says how many notes are downloading from iCloud while importing', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.vaults.set(1, {
      ...noVault(),
      path: ZAONUS,
      progress: progress({ total: 225, read: 120, downloading: 3 }),
    })
    renderRoute('/campaigns/1/lore')

    expect(
      await screen.findByText('Importing: 120 of 225 notes read · 3 notes downloading from iCloud'),
    ).toBeInTheDocument()
  })

  it('shows progress while importing, then the lore it imported', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.vaults.set(1, { ...noVault(), path: ZAONUS, progress: progress({ total: 225, read: 120 }) })
    renderRoute('/campaigns/1/lore')

    expect(await screen.findByText('Importing: 120 of 225 notes read')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Import progress' })).toHaveAttribute('value', '120')
    expect(screen.getByRole('button', { name: 'Re-scan' })).toBeDisabled()

    // The import finishes and writes an entry; the next poll picks both up.
    api.lore.push(vaultEntry(9, 'Borin Ironhand'))
    api.vaults.set(1, {
      ...noVault(),
      path: ZAONUS,
      entry_count: 1,
      last_import: { finished_at: '2026-12-04T10:01:00.000Z', notes: 1, skipped: 0, warnings: 0 },
      progress: progress({ state: 'done', total: 1, read: 1, added: 1 }),
    })

    expect(
      await screen.findByRole('link', { name: 'Borin Ironhand' }, { timeout: VAULT_POLL_MS * 3 }),
    ).toBeInTheDocument()
    expect(screen.getByText(/^1 note · imported/)).toBeInTheDocument()
  })

  it('picks up an import LoreIQ ran on its own after a note was saved', async () => {
    const api = connected()
    renderRoute('/campaigns/1/lore')
    expect(await screen.findByRole('link', { name: 'Note 1' })).toBeInTheDocument()

    // The watcher imports a new note; it starts and finishes between two polls.
    api.lore.push(vaultEntry(9, 'Borin Ironhand'))
    const status = api.vaults.get(1)!
    status.entry_count = 3
    status.progress = progress({ state: 'done', finished_at: '2026-12-04T10:05:00.000Z', total: 3, read: 3, added: 1 })

    expect(
      await screen.findByRole('link', { name: 'Borin Ironhand' }, { timeout: VAULT_IDLE_POLL_MS * 2 }),
    ).toBeInTheDocument()
  }, VAULT_IDLE_POLL_MS * 3)

  it('shows the last import and its details', async () => {
    connected()
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    const region = await panel()
    expect(within(region).getByText(/^2 notes · imported .* · 1 warning$/)).toBeInTheDocument()
    expect(within(region).getByText(ZAONUS)).toBeInTheDocument()
    await user.click(within(region).getByText('Import details'))
    expect(within(region).getByText('2 added, 0 updated, 0 unchanged, 0 removed.')).toBeInTheDocument()
    expect(within(region).getByRole('list', { name: 'Warnings' })).toHaveTextContent(
      'Locations/Broken.md: frontmatter is not valid YAML',
    )
    expect(within(region).getByRole('list', { name: 'Waiting for iCloud' })).toHaveTextContent(
      'People/Hollis Crane.md',
    )
    expect(within(region).getByRole('list', { name: 'Left out' })).toHaveTextContent(
      'Templates/: skipped folder',
    )
  })

  it('shows why an import failed', async () => {
    const api = connected()
    api.vaults.get(1)!.progress = progress({ state: 'failed', error: "The vault folder isn't there any more." })
    renderRoute('/campaigns/1/lore')

    expect(await screen.findByRole('alert')).toHaveTextContent("The vault folder isn't there any more.")
  })

  it('says when the notes are ready to search', async () => {
    const api = connected()
    api.vaults.get(1)!.search = { chunks: 1010, embedded: 1010, state: 'ready', problem: null }
    renderRoute('/campaigns/1/lore')

    expect(await within(await panel()).findByText('Search ready: 1,010 sections indexed.')).toBeInTheDocument()
  })

  it('shows indexing progress until every section is embedded', async () => {
    const api = connected()
    api.vaults.get(1)!.search = { chunks: 1010, embedded: 420, state: 'embedding', problem: null }
    renderRoute('/campaigns/1/lore')

    expect(await screen.findByText('Indexing for search: 420 of 1,010 sections embedded…')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Search indexing progress' })).toHaveAttribute('value', '420')

    // Polled while embedding, so the panel catches the end without a reload.
    api.vaults.get(1)!.search = { chunks: 1010, embedded: 1010, state: 'ready', problem: null }
    expect(
      await screen.findByText('Search ready: 1,010 sections indexed.', {}, { timeout: VAULT_POLL_MS * 3 }),
    ).toBeInTheDocument()
  })

  it('says why embedding is waiting', async () => {
    const api = connected()
    api.vaults.get(1)!.search = {
      chunks: 1010,
      embedded: 0,
      state: 'waiting',
      problem: 'The embedding model "nomic-embed-text" isn\'t installed. Install it with: ollama pull nomic-embed-text',
    }
    renderRoute('/campaigns/1/lore')

    expect(
      await within(await panel()).findByText(
        /^Search: 0 of 1,010 sections embedded\. The embedding model "nomic-embed-text" isn't installed/,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('shows no search line while importing, or before anything is indexed', async () => {
    const api = connected()
    api.vaults.get(1)!.search = { chunks: 0, embedded: 0, state: 'ready', problem: null }
    renderRoute('/campaigns/1/lore')
    const region = await panel()
    expect(within(region).queryByText(/^Search/)).not.toBeInTheDocument()

    api.vaults.set(1, {
      ...api.vaults.get(1)!,
      progress: progress({ total: 10, read: 2 }),
      search: { chunks: 40, embedded: 3, state: 'embedding', problem: null },
    })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Re-scan' }))
    expect(await within(region).findByText(/^Importing:/)).toBeInTheDocument()
    expect(within(region).queryByText(/^Indexing for search/)).not.toBeInTheDocument()
  })

  it('re-scans', async () => {
    const api = connected()
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Re-scan' }))

    expect(api.calls.some((call) => call.method === 'POST' && call.path.endsWith('/vault/import'))).toBe(
      true,
    )
    expect(await screen.findByText(/^Importing:/)).toBeInTheDocument()
  })

  it('confirms with the count before changing to another folder', async () => {
    const api = connected(2)
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Change' }))
    const input = screen.getByRole('textbox', { name: 'Vault folder' })
    await user.clear(input)
    await user.type(input, '/Users/bob/Vaults/Other')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    const dialog = screen.getByRole('dialog', { name: 'Change the vault' })
    expect(dialog).toHaveTextContent(
      'The 2 entries imported from Zaonus will be removed from LoreIQ, and Other will be imported instead.',
    )
    expect(api.calls.some((call) => call.method === 'PUT')).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: 'Change vault' }))

    expect(await screen.findByText('Vault: Other')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Note 1' })).not.toBeInTheDocument()
  })

  it('saves new excludes for the same folder without asking', async () => {
    const api = connected()
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Change' }))
    await user.type(screen.getByRole('textbox', { name: 'Vault folder' }), '/')
    await user.type(screen.getByRole('textbox', { name: 'Leave out (optional)' }), 'Drafts/*')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.calls.some((call) => call.method === 'PUT')).toBe(true))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('cancelling a change leaves the vault as it was', async () => {
    connected()
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Change' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByText('Vault: Zaonus')).toBeInTheDocument()
  })

  it('disconnects after a confirmation that gives the count', async () => {
    connected(2)
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Disconnect' }))
    const dialog = screen.getByRole('dialog', { name: 'Disconnect the vault' })
    expect(dialog).toHaveTextContent('Disconnect Zaonus? The 2 entries imported from it will be removed')
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }))

    expect(await screen.findByRole('button', { name: 'Connect a vault' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Note 1' })).not.toBeInTheDocument()
  })

  it('another device sees the vault but cannot change it', async () => {
    const api = connected()
    api.vaults.get(1)!.can_change = false
    renderRoute('/campaigns/1/lore')

    const region = await panel()
    expect(within(region).getByRole('button', { name: 'Re-scan' })).toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: 'Change' })).not.toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument()
  })

  it('another device without a vault is told where to connect one', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.vaults.set(1, { ...noVault(), can_change: false })
    renderRoute('/campaigns/1/lore')

    expect(await screen.findByText('Connect one on the Mac that runs LoreIQ.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect a vault' })).not.toBeInTheDocument()
  })

  /** An imported campaign: vault notes, but no vault folder (D158). */
  function imported(count = 2) {
    const api = fakeApi(
      [campaign(1, 'Zaonus')],
      [...Array.from({ length: count }, (_, n) => vaultEntry(n + 1, `Note ${n + 1}`)), entry(9, 1, 'Mara')],
    )
    api.vaults.set(1, { ...noVault(), entry_count: count })
    return api
  }

  it('says where an imported campaign\'s vault notes came from', async () => {
    imported(2)
    renderRoute('/campaigns/1/lore')

    const region = await panel()
    expect(region).toHaveTextContent(
      '2 notes came from an Obsidian vault in the imported file. Connect that vault to keep them up to date, or remove them.',
    )
    expect(within(region).getByRole('button', { name: 'Connect a vault' })).toBeInTheDocument()
    expect(within(region).getByRole('button', { name: 'Remove them' })).toBeInTheDocument()
  })

  it('says "note" for one imported vault note', async () => {
    imported(1)
    renderRoute('/campaigns/1/lore')

    expect(await panel()).toHaveTextContent('1 note came from an Obsidian vault')
  })

  it('removes the imported vault notes after a confirmation, keeping other lore', async () => {
    const api = imported(2)
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Remove them' }))
    const dialog = screen.getByRole('dialog', { name: 'Remove the vault notes' })
    expect(dialog).toHaveTextContent('Remove the 2 notes that came from an Obsidian vault?')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    await waitFor(() => expect(screen.queryByRole('link', { name: 'Note 1' })).not.toBeInTheDocument())
    expect(screen.getByRole('link', { name: 'Mara' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await panel()).toHaveTextContent('Import your campaign notes')
    expect(api.calls.some((call) => call.method === 'DELETE' && call.path === '/api/campaigns/1/vault')).toBe(true)
  })

  it('cancelling the removal keeps the imported notes', async () => {
    imported(2)
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Remove them' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Note 1' })).toBeInTheDocument()
  })

  it('shows why the imported notes could not be removed', async () => {
    const api = imported(2)
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()
    await user.click(within(await panel()).getByRole('button', { name: 'Remove them' }))
    api.fail = (method, path) => method === 'DELETE' && path.endsWith('/vault')

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      "Couldn't remove the notes: Boom.",
    )
  })

  it('connecting a vault on an imported campaign keeps its notes for matching', async () => {
    imported(2)
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    await user.click(within(await panel()).getByRole('button', { name: 'Connect a vault' }))
    await user.type(screen.getByLabelText('Vault folder'), ZAONUS)
    await user.click(screen.getByRole('button', { name: 'Connect' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await screen.findByText(ZAONUS)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Note 1' })).toBeInTheDocument()
  })

  it('another device sees the imported-notes note without Remove', async () => {
    const api = imported(2)
    api.vaults.get(1)!.can_change = false
    renderRoute('/campaigns/1/lore')

    const region = await panel()
    expect(region).toHaveTextContent('2 notes came from an Obsidian vault')
    expect(within(region).queryByRole('button', { name: 'Remove them' })).not.toBeInTheDocument()
    expect(within(region).getByText('Connect one on the Mac that runs LoreIQ.')).toBeInTheDocument()
  })

  it('offers a retry when the status cannot load', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.fail = (_, path) => path.endsWith('/vault')
    renderRoute('/campaigns/1/lore')
    const user = userEvent.setup()

    expect(await screen.findByText(/Couldn't load the vault's status/)).toBeInTheDocument()
    api.fail = null
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByRole('button', { name: 'Connect a vault' })).toBeInTheDocument()
  })
})

describe('vault entries', () => {
  it('are read-only, with Open in Obsidian and their file', async () => {
    connected()
    renderRoute('/campaigns/1/lore/1')

    expect(await screen.findByRole('heading', { level: 2, name: 'Note 1' })).toBeInTheDocument()
    expect(screen.getByText('People/Note 1.md')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Open in Obsidian' })).toHaveAttribute(
      'href',
      'obsidian://open?path=' + encodeURIComponent(`${ZAONUS}/People/Note 1.md`),
    )
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it("can't be opened in the editor", async () => {
    connected()
    const app = renderRoute('/campaigns/1/lore/1/edit')

    expect(await screen.findByRole('link', { name: 'Open in Obsidian' })).toBeInTheDocument()
    expect(app.path()).toBe('/campaigns/1/lore/1')
  })

  it('show repeated infobox keys as separate rows', async () => {
    const api = connected(0)
    api.lore.push(
      vaultEntry(5, 'Sela', 'Pantheon/Sela.md'),
    )
    api.lore[0].fields = [
      { key: 'Domain', value: 'Sea' },
      { key: 'Domain', value: 'Storms' },
    ]
    renderRoute('/campaigns/1/lore/5')

    const table = await screen.findByRole('table', { name: 'Fields' })
    expect(within(table).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'DomainSea',
      'DomainStorms',
    ])
  })

  it('flag a hand-written entry that a vault note shares a name with', async () => {
    fakeApi([campaign(1, 'Zaonus')], [entry(3, 1, 'Borin', { also_in_vault: true }), entry(4, 1, 'Mara')])
    renderRoute('/campaigns/1/lore')

    const borin = (await screen.findByRole('link', { name: 'Borin' })).closest('li')!
    const mara = screen.getByRole('link', { name: 'Mara' }).closest('li')!
    expect(within(borin).getByText('Also in the vault')).toBeInTheDocument()
    expect(within(mara).queryByText('Also in the vault')).not.toBeInTheDocument()
  })

  it('show the flag on the hand-written entry too', async () => {
    fakeApi([campaign(1, 'Zaonus')], [entry(3, 1, 'Borin', { also_in_vault: true })])
    renderRoute('/campaigns/1/lore/3')

    expect(await screen.findByText('Also in the vault')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Edit' })).toBeInTheDocument()
  })
})

describe('a vault entry page', () => {
  it('shows the note without its infobox or raw wikilinks', async () => {
    const api = connected(0)
    api.lore.push(
      entry(5, 1, 'Borin', {
        source: 'vault',
        vault_file: 'People/Borin.md',
        fields: [{ key: 'Race', value: 'Dwarf' }],
        body: '> [!infobox]\n> # Borin the Smith\n> **Race:** Dwarf\n\nWorks in [[Brinemoor|the harbor town]].',
      }),
    )
    renderRoute('/campaigns/1/lore/5')

    expect(await screen.findByText('Works in the harbor town.')).toBeInTheDocument()
    expect(screen.queryByText('Borin the Smith')).not.toBeInTheDocument()
    expect(screen.queryByText(/\[!infobox\]/)).not.toBeInTheDocument()
  })

  it('leaves a hand-written entry’s body as written', async () => {
    fakeApi([campaign(1, 'Zaonus')], [entry(3, 1, 'Mara', { body: 'Knows [[Borin]].' })])
    renderRoute('/campaigns/1/lore/3')

    expect(await screen.findByText('Knows [[Borin]].')).toBeInTheDocument()
  })
})

describe('links between vault entries', () => {
  function linked() {
    const api = connected(0)
    api.lore.push(
      entry(5, 1, 'Ysolde Venn', {
        source: 'vault',
        vault_file: 'People/Ysolde Venn.md',
        body: 'Trusts [[Borin Ironhand|the smith]], fears [[The Drowned Bell]].',
        links: [
          { target: 'Borin Ironhand', entry_id: 7 },
          { target: 'The Drowned Bell', entry_id: null },
        ],
      }),
      entry(7, 1, 'Borin Ironhand', {
        source: 'vault',
        vault_file: 'People/Borin Ironhand.md',
        link_aliases: ['the smith'],
        backlinks: [
          { id: 5, name: 'Ysolde Venn', type: 'npc' },
          { id: 6, name: 'Brinemoor', type: 'location' },
        ],
      }),
    )
    return api
  }

  it('a resolved link goes to its entry; a missing one stays text', async () => {
    linked()
    const app = renderRoute('/campaigns/1/lore/5')
    const user = userEvent.setup()

    const link = await screen.findByRole('link', { name: 'the smith' })
    expect(screen.getByText(/fears The Drowned Bell\./)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'The Drowned Bell' })).not.toBeInTheDocument()
    await user.click(link)

    expect(await screen.findByRole('heading', { level: 2, name: 'Borin Ironhand' })).toBeInTheDocument()
    expect(app.path()).toBe('/campaigns/1/lore/7')
  })

  it('shows link aliases and the entries that link here', async () => {
    linked()
    renderRoute('/campaigns/1/lore/7')

    expect(await screen.findByText('Called in your notes: the smith')).toBeInTheDocument()
    const linkedFrom = screen.getByRole('region', { name: 'Linked from' })
    expect(within(linkedFrom).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Ysolde Venn',
      'Brinemoor',
    ])
    expect(within(linkedFrom).getByRole('link', { name: 'Brinemoor' })).toHaveAttribute(
      'href',
      '/campaigns/1/lore/6',
    )
  })

  it('links every spelling of a target the API lists', async () => {
    const api = connected(0)
    api.lore.push(
      entry(5, 1, 'Roads', {
        source: 'vault',
        vault_file: 'Roads.md',
        body: 'Take [[Straße]] or [[STRASSE]].',
        links: [
          { target: 'Straße', entry_id: 8 },
          { target: 'STRASSE', entry_id: 8 },
        ],
      }),
    )
    renderRoute('/campaigns/1/lore/5')

    expect(await screen.findByRole('link', { name: 'Straße' })).toHaveAttribute('href', '/campaigns/1/lore/8')
    expect(screen.getByRole('link', { name: 'STRASSE' })).toHaveAttribute('href', '/campaigns/1/lore/8')
  })

  it('an entry nothing links to has no Linked from section', async () => {
    linked()
    renderRoute('/campaigns/1/lore/5')

    await screen.findByRole('heading', { level: 2, name: 'Ysolde Venn' })
    expect(screen.queryByRole('region', { name: 'Linked from' })).not.toBeInTheDocument()
  })
})
