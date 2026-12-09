import { expect, test } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DevicePage } from './device.page.ts'
import { SettingsPage } from './settings.page.ts'

// The user menu at the far end of the top bar (src/components/app-layout/UserMenu.tsx), on a real
// build: opened from the device's avatar, or from the "Menu" button while the device has no
// identity. The device's identity needs WebCrypto, so this spec runs in a secure context
// (playwright.config.ts). How it opens, closes and moves focus is in UserMenu.test.tsx.

test('reaches Settings from the avatar on a desktop', async ({ page }) => {
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await layout.chooseFromUserMenu(await layout.findUserMenuButton(), 'Settings')
  await expect(new SettingsPage(page).heading).toBeVisible()
})

test('reaches Settings from the avatar on a phone', async ({ page }) => {
  const layout = new AppLayoutPage(page)
  await layout.gotoOnPhone()
  await layout.chooseFromUserMenu(await layout.findUserMenuButton(), 'Settings')
  await expect(new SettingsPage(page).heading).toBeVisible()
})

test('reaches Settings from the "Menu" button when the device has no identity', async ({
  page,
}) => {
  await new DevicePage(page).withoutCore()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnPhone()
  await layout.chooseFromUserMenu(layout.noIdentityMenuButton, 'Settings')
  await expect(new SettingsPage(page).heading).toBeVisible()
})

test('takes the same place on a phone with no identity as the avatar does', async ({ context }) => {
  const withIdentity = new AppLayoutPage(await context.newPage())
  const withoutPage = await context.newPage()
  await new DevicePage(withoutPage).withoutCore()
  const without = new AppLayoutPage(withoutPage)
  await Promise.all([withIdentity.gotoOnPhone(), without.gotoOnPhone()])
  const avatarButton = await (await withIdentity.findUserMenuButton()).boundingBox()
  expect(await without.noIdentityMenuButton.boundingBox()).toEqual(avatarButton)
})

test.describe('with the menu open from the keyboard on a desktop', () => {
  test('Tab closes it', async ({ page }) => {
    const layout = new AppLayoutPage(page)
    await layout.gotoOnDesktop()
    await layout.openUserMenuWithKeyboard(await layout.findUserMenuButton())
    await page.keyboard.press('Tab')
    await expect(layout.userMenu).toBeHidden()
  })

  test('Tab moves focus to the sidebar’s first link, after the button', async ({ page }) => {
    const layout = new AppLayoutPage(page)
    await layout.gotoOnDesktop()
    await layout.openUserMenuWithKeyboard(await layout.findUserMenuButton())
    await page.keyboard.press('Tab')
    await expect(layout.sidebarLink('Dashboard')).toBeFocused()
  })

  test('Shift+Tab closes it', async ({ page }) => {
    const layout = new AppLayoutPage(page)
    await layout.gotoOnDesktop()
    await layout.openUserMenuWithKeyboard(await layout.findUserMenuButton())
    await page.keyboard.press('Shift+Tab')
    await expect(layout.userMenu).toBeHidden()
  })

  test('Shift+Tab moves focus to the brand, before the button', async ({ page }) => {
    const layout = new AppLayoutPage(page)
    await layout.gotoOnDesktop()
    await layout.openUserMenuWithKeyboard(await layout.findUserMenuButton())
    await page.keyboard.press('Shift+Tab')
    await expect(layout.brand).toBeFocused()
  })
})
