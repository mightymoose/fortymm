import { afterEach, describe, expect } from 'vitest'
import { syncActivity } from '../../../device/sync-activity.ts'
import { it } from '../../../setupTests.ts'
import { AppLayoutPage } from '../../AppLayout.page.tsx'

// The timing (200ms, then at least 1s) is tested in lib/useDelayedPresence.test.ts.
const props = { sidebarExpanded: true, sidebarId: 'sidebar', onToggleSidebar: () => {} }

describe('SyncIndicator', () => {
  afterEach(() => {
    syncActivity.setRunning(false)
  })

  it('shows "Syncing" in the top bar while the device syncs', async () => {
    syncActivity.setRunning(true)
    const page = await AppLayoutPage.renderTopBar(props)
    expect(await page.findSyncIndicator()).toBeInTheDocument()
  })

  it('shows nothing while the device is not syncing', async () => {
    const page = await AppLayoutPage.renderTopBar(props)
    await page.findBanner()
    expect(page.querySyncIndicator()).toBeNull()
  })

  it('turns', async () => {
    syncActivity.setRunning(true)
    const page = await AppLayoutPage.renderTopBar(props)
    expect(await page.findSyncIndicator()).toHaveClass('fm-ic--spin')
  })

  it('is in no live region, so a sync is not announced', async () => {
    syncActivity.setRunning(true)
    const page = await AppLayoutPage.renderTopBar(props)
    const indicator = await page.findSyncIndicator()
    expect(indicator.closest('[aria-live], [role="status"], [role="alert"], [role="log"]')).toBeNull()
  })

  it('is not something to press', async () => {
    syncActivity.setRunning(true)
    const page = await AppLayoutPage.renderTopBar(props)
    const indicator = await page.findSyncIndicator()
    expect(indicator.closest('button, a')).toBeNull()
  })
})
