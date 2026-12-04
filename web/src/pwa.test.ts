// Checks that the PWA manifest is valid and that everything it and index.html
// point to exists, so a broken icon path fails here instead of on a phone.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const web = resolve(import.meta.dirname, '..')
const publicDir = resolve(web, 'public')
const manifest = JSON.parse(readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8'))
const indexHtml = readFileSync(resolve(web, 'index.html'), 'utf8')

type Icon = { src: string; sizes: string; purpose?: string }

describe('PWA manifest', () => {
  it('names the app and opens standalone from the root', () => {
    expect(manifest.name).toBe('LoreIQ')
    expect(manifest.short_name).toBe('LoreIQ')
    expect(manifest.display).toBe('standalone')
    expect(manifest.start_url).toBe('/')
  })

  it('has the 192 px and 512 px icons browsers require, plus a maskable one', () => {
    const icons: Icon[] = manifest.icons
    const sizes = icons.map((icon) => icon.sizes)

    expect(sizes).toContain('192x192')
    expect(sizes).toContain('512x512')
    expect(icons.some((icon) => icon.purpose === 'maskable')).toBe(true)
  })

  it('points only to icon files that exist', () => {
    for (const icon of manifest.icons as Icon[]) {
      expect(existsSync(resolve(publicDir, `.${icon.src}`)), icon.src).toBe(true)
    }
  })
})

describe('index.html', () => {
  it('links the manifest, favicon and Apple touch icon, and they exist', () => {
    for (const href of ['/manifest.webmanifest', '/favicon.svg', '/icons/apple-touch-icon.png']) {
      expect(indexHtml).toContain(`href="${href}"`)
      expect(existsSync(resolve(publicDir, `.${href}`)), href).toBe(true)
    }
  })

  it('uses LoreIQ as the page title', () => {
    expect(indexHtml).toContain('<title>LoreIQ</title>')
  })
})
