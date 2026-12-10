import { expect, test } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DashboardPage } from './dashboard.page.ts'
import { SettingsPage } from './settings.page.ts'

// The dashboard's welcome and the note about the picked name (src/components/DashboardScreen.tsx),
// on a real build. The note needs the device's identity, which needs WebCrypto, so this spec runs
// in a secure context (playwright.config.ts).

for (const width of ['Phone', 'Desktop'] as const) {
  test.describe(`on a ${width.toLowerCase()}`, () => {
    test.beforeEach(async ({ page }) => {
      await new AppLayoutPage(page)[`gotoOn${width}`]()
    })

    test('names the same name the top bar shows', async ({ page }) => {
      const username = await new AppLayoutPage(page).findUsername()
      await expect(new DashboardPage(page).generatedNameNote).toContainText(
        `We picked a name to get you started: ${username}.`,
      )
    })

    test('does not scroll sideways', async ({ page }) => {
      const dashboard = new DashboardPage(page)
      await dashboard.generatedNameNote.waitFor()
      expect(await dashboard.scrollsSideways()).toBe(false)
    })

    test('changes the name in Settings', async ({ page }) => {
      await new DashboardPage(page).changeNameLink.click()
      await expect(new SettingsPage(page).heading).toBeVisible()
    })

    test('starts a new match', async ({ page }) => {
      await new DashboardPage(page).welcomeLink('New match').click()
      await expect(page).toHaveURL(/\/matches\/new$/)
    })

    test('browses matches', async ({ page }) => {
      await new DashboardPage(page).welcomeLink('Browse matches').click()
      await expect(page).toHaveURL(/\/matches$/)
    })
  })
}

// A link drawn as a button keeps its text colour under the pointer, as the board's buttons do,
// rather than turning orange as the page's other links do (the button hover rules in src/design-system/kit.css).
for (const name of ['New match', 'Browse matches'] as const) {
  test(`keeps ${name}'s text colour under the pointer`, async ({ page }) => {
    const dashboard = new DashboardPage(page)
    await new AppLayoutPage(page).gotoOnDesktop()
    const atRest = await dashboard.welcomeLinkColour(name, { hovered: false })
    expect(await dashboard.welcomeLinkColour(name, { hovered: true })).toBe(atRest)
  })
}
