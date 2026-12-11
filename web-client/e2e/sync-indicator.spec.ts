import { expect, test, type BrowserContext } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DevicePage } from './device.page.ts'

// The top bar's sync indicator (src/components/app-layout/TopBar/SyncIndicator.tsx) in the real
// app against the real api. Each test is a new device whose run at start is kept going by holding
// its pull back from the api, so the indicator shows because a sync is going, until the test lets
// the pull through. What jsdom can't check is here: that the kit's CSS turns it, keeps it still
// for reduced motion, that it moves nothing in the bar, and that a second tab of the same device
// shows the first's sync through the real BroadcastChannel and Web Locks
// (src/device/sync-activity.ts). When it shows (200ms, then at least 1s) is tested in
// src/lib/useDelayedPresence.test.ts.

test('shows while the device syncs', async ({ page }) => {
  await new DevicePage(page).withHeldPulls()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await expect(layout.syncIndicator).toBeVisible()
})

test('goes once the sync has ended', async ({ page }) => {
  const device = new DevicePage(page)
  const release = await device.withHeldPulls()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await layout.syncIndicator.waitFor()
  release()
  await device.findSyncMark()
  await expect(layout.syncIndicator).toBeHidden()
})

test('turns', async ({ page }) => {
  await new DevicePage(page).withHeldPulls()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await expect(layout.syncIndicator).toHaveCSS('animation-name', 'fm-spin')
})

test('stays still for people who ask for reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await new DevicePage(page).withHeldPulls()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await expect(layout.syncIndicator).toHaveCSS('animation-name', 'none')
})

test.describe('another tab of the device', () => {
  // A tab that has landed and whose own sync has ended (`here`), then a second tab (`there`)
  // whose run at start is held at its pull.
  async function syncingThere(context: BrowserContext) {
    const herePage = await context.newPage()
    const here = new AppLayoutPage(herePage)
    await here.gotoOnDesktop()
    await new DevicePage(herePage).findSyncMark()
    await here.waitForNoSyncIndicator()
    const therePage = await context.newPage()
    await new DevicePage(therePage).withHeldPulls()
    await new AppLayoutPage(therePage).gotoOnDesktop()
    return { here, therePage }
  }

  test('shows here while it syncs', async ({ context }) => {
    const { here } = await syncingThere(context)
    await expect(here.syncIndicator).toBeVisible()
  })

  test('goes here when that tab is closed in the middle of its sync', async ({ context }) => {
    const { here, therePage } = await syncingThere(context)
    await here.syncIndicator.waitFor()
    await therePage.close()
    await expect(here.syncIndicator).toBeHidden()
  })
})

test('leaves the brand centred on phones', async ({ page }) => {
  await new DevicePage(page).withHeldPulls()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnPhone()
  await layout.syncIndicator.waitFor()
  expect(await layout.brandOffCentre()).toBeLessThan(1)
})
