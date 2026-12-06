// Phone access on the Settings screen, on the stack that listens on the network
// (LAN access on; see playwright.config.ts). The browser is this Mac, so it sees
// the QR code. Pairing itself needs a second device (a request from an address
// that isn't this machine's), so the server tests cover it (tests/test_access.py).
import { expect, test } from './fixtures.ts'

test.describe.configure({ mode: 'serial' })

test('the Mac sees a pairing QR code for the IP address and one for the .local name', async ({
  page,
}) => {
  await page.goto('/settings')

  const section = page.getByRole('region', { name: 'Phone access' })
  const byIp = section.getByRole('img', { name: /^QR code that pairs a phone and opens http:\/\/[\d.]+:8004$/ })
  const byName = section.getByRole('img', { name: /^QR code that pairs a phone and opens http:\/\/.+\.local:8004$/ })
  for (const qr of [byIp, byName]) {
    await expect(qr).toBeVisible()
    // The image really is the SVG the server drew.
    await expect(qr).toHaveJSProperty('complete', true)
    expect(await qr.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0)
    const address = (await qr.getAttribute('alt'))!.replace('QR code that pairs a phone and opens ', '')
    await expect(section.getByText(address, { exact: true })).toBeVisible()
  }
  expect(await byIp.getAttribute('src')).not.toBe(await byName.getAttribute('src'))
})

test('Unpair all devices confirms, then shows a new QR code', async ({ page }) => {
  await page.goto('/settings')
  const section = page.getByRole('region', { name: 'Phone access' })
  const qr = section.getByRole('img', { name: /^QR code that pairs a phone and opens http:\/\/[\d.]+:/ })
  const before = await qr.getAttribute('src')

  await section.getByRole('button', { name: 'Unpair all devices' }).click()
  const dialog = page.getByRole('dialog', { name: 'Unpair all devices' })
  await expect(dialog).toContainText('has to scan the new QR code')
  await dialog.getByRole('button', { name: 'Unpair all devices' }).click()

  await expect(dialog).toBeHidden()
  await expect(qr).not.toHaveAttribute('src', before!)
})

test('the main stack, LAN access off, says how to turn it on', async ({ page }) => {
  await page.goto('http://127.0.0.1:8001/settings')

  await expect(page.getByRole('region', { name: 'Phone access' })).toContainText(
    'LAN access is off, so only this Mac can open LoreIQ.',
  )
  await expect(page.getByRole('region', { name: 'Phone access' }).getByText('loreiq --lan')).toBeVisible()
})
