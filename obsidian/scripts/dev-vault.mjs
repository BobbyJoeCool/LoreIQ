// Makes a development vault for trying the plugin in Obsidian: a copy of the test fixture vault
// (never a real campaign vault) with the plugin's built files linked into it, so a rebuild shows
// up after "Reload app without saving".
//
//   npm run dev-vault            create obsidian/.dev-vault (refuses if it exists)
//   npm run dev-vault -- --fresh delete and recreate it
//
// Then open obsidian/.dev-vault as a vault in Obsidian and run `npm run dev` to rebuild on save.

import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureVault = resolve(pluginDir, '../tests/fixtures/vault')
const devVault = join(pluginDir, '.dev-vault')
const fresh = process.argv.includes('--fresh')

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

if (!existsSync(join(pluginDir, 'main.js'))) {
  console.warn('main.js is not built yet: run `npm run build` or `npm run dev` before opening the vault.')
}
console.log(`Development vault ready: ${devVault}`)
