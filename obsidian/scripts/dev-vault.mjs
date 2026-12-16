// Makes a development vault for trying the plugin in Obsidian: a copy of the test fixture vault
// (never a real campaign vault) with the plugin's built files linked into it, so a rebuild shows
// up after "Reload app without saving".
//
//   npm run dev-vault                                  create obsidian/.dev-vault (refuses if it exists)
//   npm run dev-vault -- --fresh                       delete and recreate it
//   npm run dev-vault -- --server http://127.0.0.1:8765  point the plugin at a test server
//
// A test server keeps your real campaigns out of it: see obsidian/MANUAL-CHECK.md.
//
// Then open obsidian/.dev-vault as a vault in Obsidian and run `npm run dev` to rebuild on save.

import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureVault = resolve(pluginDir, '../tests/fixtures/vault')
const devVault = join(pluginDir, '.dev-vault')
const fresh = process.argv.includes('--fresh')
const serverAt = process.argv.indexOf('--server')
const server = serverAt === -1 ? null : process.argv[serverAt + 1]
if (serverAt !== -1 && !/^https?:\/\/[^/]+$/.test(server ?? '')) {
  console.error('--server needs an address like http://127.0.0.1:8765')
  process.exit(1)
}

if (existsSync(devVault)) {
  if (!fresh) {
    console.error(`${devVault} already exists. Run with --fresh to recreate it.`)
    process.exit(1)
  }
  rmSync(devVault, { recursive: true, force: true })
}

// The fixture's zip is a test input, not a note.
cpSync(fixtureVault, devVault, {
  recursive: true,
  filter: (source) => basename(source) !== 'Archive.zip',
})

const installed = join(devVault, '.obsidian', 'plugins', 'loreiq')
mkdirSync(installed, { recursive: true })
for (const file of ['main.js', 'manifest.json', 'styles.css']) {
  symlinkSync(join(pluginDir, file), join(installed, file))
}
writeFileSync(join(devVault, '.obsidian', 'community-plugins.json'), '["loreiq"]\n')
if (server) {
  writeFileSync(join(installed, 'data.json'), `${JSON.stringify({ serverUrl: server }, null, 2)}\n`)
}

// A template with a guide, and a note made from it, for trying Fill out the template (#124).
const sample = {
  'Templates/Person.md': `---
template: Person
---

> [!infobox]
> **Race:**
> **Occupation:**
> **Voice:**

### Description

### Personality

### Backstory
Where were they born, and what drove them out?

### Connections
`,
  'Templates/Guides/Person.md': `What each part of the Person template holds.

- **Race**, **Occupation**: a word or two.
- **Voice**: how they sound, in a few words an actor could use.
- **Description**: two or three sentences on how they look and carry themselves.
- **Personality**: three traits, one of them a flaw.
- **Backstory**: a short paragraph ending in why they're where the party meets them.
- **Connections**: two or three people or factions in the campaign, as [[wikilinks]], each with a line on the tie.
`,
  'People/Odile Varr.md': `---
template: Person
---

> [!infobox]
> **Race:** Human
> **Occupation:**
> **Voice:**

### Description
A harbour clerk in Brinemoor with ink on every finger.

### Personality

### Backstory
Where were they born, and what drove them out?

### Connections
`,
}
for (const [path, text] of Object.entries(sample)) {
  mkdirSync(dirname(join(devVault, path)), { recursive: true })
  writeFileSync(join(devVault, path), text)
}
writeFileSync(join(devVault, '.obsidian', 'templates.json'), '{"folder": "Templates"}\n')

if (!existsSync(join(pluginDir, 'main.js'))) {
  console.warn('main.js is not built yet: run `npm run build` or `npm run dev` before opening the vault.')
}
console.log(`Development vault ready: ${devVault}`)
