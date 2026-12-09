import { expect, test } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DevicePage } from './device.page.ts'
import { countPlayersNamed } from './players-api.ts'

// One sync cycle at landing (src/device/land.ts, src/journal/sync.ts), in the real app against the
// real api. Each test has a fresh browser context: a new device. Signing needs WebCrypto, so this
// spec runs in a secure context (playwright.config.ts).

test("a new device's cycle sends its hello and has it acknowledged", async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  expect(await device.findSyncMark()).toMatchObject({ sync: 'applied', sent: 1, acknowledged: 1 })
})

test("a new device's hello ends acknowledged in its journal", async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  expect(await device.findJournalStates()).toEqual(['acknowledged'])
})

test("a new device's username is then among the api's players, once", async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  await device.findSyncMark()
  const username = await new AppLayoutPage(page).findUsername()
  expect(await countPlayersNamed(page.request, username)).toBe(1)
})

test('a second cycle, on the next page load, has nothing to send', async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  await device.findSyncMark()
  await device.reload()
  expect(await device.findSyncMark()).toMatchObject({ sync: 'nothing-to-send' })
})

// The first tab's post is held at the network until the second tab's cycle has settled, so the
// first holds the sync lock throughout.
test("of two tabs landing together, the second's cycle finds the lock held: busy", async ({ context }) => {
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await context.route('**/api/v1/parcels**', async (route) => {
    await released
    await route.continue()
  })
  const posting = context.waitForEvent('request', (request) => request.url().includes('/api/v1/parcels'))
  const first = new DevicePage(await context.newPage())
  await first.goto()
  await posting
  const second = new DevicePage(await context.newPage())
  await second.goto()
  const mark = await second.findSyncMark()
  release()
  await first.findSyncMark()
  expect(mark).toEqual({ sync: 'busy' })
})
