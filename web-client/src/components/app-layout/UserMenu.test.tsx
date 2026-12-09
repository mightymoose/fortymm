import { act, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, vi } from 'vitest'
import { whoami, type Identity } from '../../device/whoami.ts'
import { it } from '../../setupTests.ts'
import { AppPage } from '../../App.page.tsx'
import { AppLayoutPage } from '../AppLayout.page.tsx'

// jsdom has no IndexedDB or Web Locks, so the device's identity is stood in for here; the real one,
// from a real key, is shown in the browser (e2e/user-menu.spec.ts).
vi.mock('../../device/whoami.ts')

const props = { sidebarExpanded: true, sidebarId: 'sidebar', onToggleSidebar: () => {} }

const identity: Identity = {
  accountId: 'ab'.repeat(32),
  playerId: 'cd'.repeat(32),
  username: 'agile-meerkat-4b8z',
  usernameConfirmed: false,
  account: 'guest',
}

const { username } = identity

function knowsWhoItIs() {
  vi.mocked(whoami).mockResolvedValue({ ok: true, identity })
}

function hasNoIdentity() {
  vi.mocked(whoami).mockResolvedValue({ ok: false, reason: 'storage-unavailable' })
}

afterEach(() => {
  vi.mocked(whoami).mockReset()
})

// Focuses the user menu's button, as Tab would, and resolves with it.
async function focusButton(page: AppLayoutPage, name = username) {
  const button = await page.findUserMenuButton(name)
  act(() => button.focus())
  return button
}

describe('UserMenu', () => {
  describe('once the device knows who it is', () => {
    it("is a button named by the device's username", async () => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      expect(await page.findUserMenuButton(username)).toBeInTheDocument()
    })

    it('says its button opens a menu', async () => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      expect(await page.findUserMenuButton(username)).toHaveAttribute('aria-haspopup', 'true')
    })

    it('says its button is collapsed until pressed', async () => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      expect(await page.findUserMenuButton(username)).toHaveAttribute('aria-expanded', 'false')
    })

    it('is closed until its button is pressed', async () => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await page.findUserMenuButton(username)
      expect(page.queryUserMenu()).toBeNull()
    })

    it('opens its menu when its button is pressed', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton(username))
      expect(await page.findUserMenu()).toBeInTheDocument()
    })

    it('says its button is expanded while the menu is open', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      const button = await page.findUserMenuButton(username)
      await user.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'true')
    })

    it('points its button at the menu it opens', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      const button = await page.findUserMenuButton(username)
      await user.click(button)
      expect(button).toHaveAttribute('aria-controls', (await page.findUserMenu()).id)
    })

    it('names its menu by its button', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton(username))
      expect(await page.findUserMenu()).toHaveAccessibleName(username)
    })

    it('holds Settings, and nothing else', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton(username))
      const items = await page.findUserMenuItems()
      expect(items.map((item) => item.textContent)).toEqual(['Settings'])
    })

    it('makes Settings a link to /settings', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton(username))
      expect(await page.findUserMenuItem('Settings')).toHaveAttribute('href', '/settings')
    })

    it.for([
      { name: 'Enter', key: '{Enter}' },
      { name: 'Space', key: ' ' },
      { name: 'ArrowDown', key: '{ArrowDown}' },
    ])(
      'opens on $name with the first item focused',
      async ({ key }, { user }) => {
        knowsWhoItIs()
        const page = await AppLayoutPage.renderTopBar(props)
        await focusButton(page)
        await user.keyboard(key)
        expect(await page.findUserMenuItem('Settings')).toHaveFocus()
      },
    )

    it('opens on ArrowUp with the last item focused', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await focusButton(page)
      await user.keyboard('{ArrowUp}')
      const items = await page.findUserMenuItems()
      expect(items.at(-1)).toHaveFocus()
    })

    it('closes on Escape', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await focusButton(page)
      await user.keyboard('{Enter}')
      await page.findUserMenu()
      await user.keyboard('{Escape}')
      expect(page.queryUserMenu()).toBeNull()
    })

    it('gives focus back to its button on Escape', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      const button = await focusButton(page)
      await user.keyboard('{Enter}')
      await page.findUserMenu()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(button).toHaveFocus())
    })

    it('closes on Tab', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await focusButton(page)
      await user.keyboard('{Enter}')
      await page.findUserMenu()
      await user.tab()
      expect(page.queryUserMenu()).toBeNull()
    })

    it('closes when the page outside it is pressed', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton(username))
      await page.findUserMenu()
      await user.click(document.body)
      expect(page.queryUserMenu()).toBeNull()
    })

    it('closes when its button is pressed again', async ({ user }) => {
      knowsWhoItIs()
      const page = await AppLayoutPage.renderTopBar(props)
      const button = await page.findUserMenuButton(username)
      await user.click(button)
      await page.findUserMenu()
      await user.click(button)
      expect(page.queryUserMenu()).toBeNull()
    })
  })

  describe('while the device has no identity', () => {
    it('is a button named "Menu" while the identity is being worked out', async () => {
      vi.mocked(whoami).mockReturnValue(new Promise(() => {}))
      const page = await AppLayoutPage.renderTopBar(props)
      expect(await page.findUserMenuButton('Menu')).toBeInTheDocument()
    })

    it('is a button named "Menu" when the device has none', async () => {
      hasNoIdentity()
      const page = await AppLayoutPage.renderTopBar(props)
      await vi.waitUntil(() => vi.mocked(whoami).mock.results.length > 0)
      await vi.mocked(whoami).mock.results[0]!.value
      expect(await page.findUserMenuButton('Menu')).toBeInTheDocument()
    })

    it('says its button opens a menu', async () => {
      hasNoIdentity()
      const page = await AppLayoutPage.renderTopBar(props)
      expect(await page.findUserMenuButton('Menu')).toHaveAttribute('aria-haspopup', 'true')
    })

    it('holds Settings, and nothing else', async ({ user }) => {
      hasNoIdentity()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton('Menu'))
      const items = await page.findUserMenuItems()
      expect(items.map((item) => item.textContent)).toEqual(['Settings'])
    })

    it('names its menu by its button', async ({ user }) => {
      hasNoIdentity()
      const page = await AppLayoutPage.renderTopBar(props)
      await user.click(await page.findUserMenuButton('Menu'))
      expect(await page.findUserMenu()).toHaveAccessibleName('Menu')
    })
  })

  describe('in the whole app', () => {
    it('goes to Settings when Settings is chosen from the avatar’s menu', async ({ user }) => {
      knowsWhoItIs()
      const app = await AppPage.render('/')
      await user.click(await app.layout.findUserMenuButton(username))
      await user.click(await app.layout.findUserMenuItem('Settings'))
      expect(await app.settings.findHeading()).toBeInTheDocument()
    })

    it('goes to Settings when Settings is chosen with the keyboard', async ({ user }) => {
      knowsWhoItIs()
      const app = await AppPage.render('/')
      await focusButton(app.layout)
      await user.keyboard('{Enter}')
      await app.layout.findUserMenu()
      await user.keyboard('{Enter}')
      expect(await app.settings.findHeading()).toBeInTheDocument()
    })

    it('goes to Settings from the "Menu" button when the device has no identity', async ({
      user,
    }) => {
      hasNoIdentity()
      const app = await AppPage.render('/')
      await user.click(await app.layout.findUserMenuButton('Menu'))
      await user.click(await app.layout.findUserMenuItem('Settings'))
      expect(await app.settings.findHeading()).toBeInTheDocument()
    })

    it('moves focus on to the sidebar after the button on Tab', async ({ user }) => {
      knowsWhoItIs()
      const app = await AppPage.render('/')
      await focusButton(app.layout)
      await user.keyboard('{Enter}')
      await app.layout.findUserMenu()
      await user.tab()
      await waitFor(async () => expect(await app.layout.findSidebarLink('Dashboard')).toHaveFocus())
    })

    it('moves focus back to the brand before the button on Shift+Tab', async ({ user }) => {
      knowsWhoItIs()
      const app = await AppPage.render('/')
      await focusButton(app.layout)
      await user.keyboard('{Enter}')
      await app.layout.findUserMenu()
      await user.tab({ shift: true })
      await waitFor(async () => expect(await app.layout.findBrand()).toHaveFocus())
    })

    it('closes the menu once Settings is chosen', async ({ user }) => {
      knowsWhoItIs()
      const app = await AppPage.render('/')
      await user.click(await app.layout.findUserMenuButton(username))
      await user.click(await app.layout.findUserMenuItem('Settings'))
      await app.settings.findHeading()
      expect(app.layout.queryUserMenu()).toBeNull()
    })
  })
})
