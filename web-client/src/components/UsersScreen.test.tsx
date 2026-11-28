import { onlineManager } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { mockAllIsIntersecting } from 'react-intersection-observer/test-utils'
import { describe, expect } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { allUsers, fakeUser, userResource, users } from '../mocks/users.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'

const first = allUsers[0].username
// The first user of the second page.
const next = allUsers[25].username

async function renderUsers() {
  const app = await AppPage.render('/users')
  return app.users
}

// A list of just this user, to look at their row.
function serveOnly(...overrides: Parameters<typeof fakeUser>) {
  server.use(users.ok({ all: [fakeUser(...overrides)] }))
}

describe('UsersScreen', () => {
  it('shows its heading', async () => {
    const page = await renderUsers()
    expect(page.heading).toBeInTheDocument()
  })

  describe('first load', () => {
    it('says it is loading users', async () => {
      const page = await renderUsers()
      expect(await page.findCount('Loading users…')).toBeInTheDocument()
    })

    it('holds the list’s place with busy skeleton rows', async () => {
      const page = await renderUsers()
      expect(await page.findList({ busy: true })).toBeInTheDocument()
    })
  })

  describe('loaded', () => {
    it('counts every user on the server', async () => {
      const page = await renderUsers()
      expect(await page.findCount('140 users')).toBeInTheDocument()
    })

    it('lists the users A–Z', async () => {
      const page = await renderUsers()
      expect(await page.findUser(first)).toBeInTheDocument()
    })

    it('is no longer busy', async () => {
      const page = await renderUsers()
      expect(await page.findList({ busy: false })).toBeInTheDocument()
    })

    it('shows the first page only', async () => {
      const page = await renderUsers()
      await page.findUser(first)
      expect(page.queryUser(next)).not.toBeInTheDocument()
    })

    it('says how many of them are shown', async () => {
      const page = await renderUsers()
      expect(await page.findText('25 of 140 shown')).toBeInTheDocument()
    })

    it('links each row to its user', async ({ user }) => {
      const app = await AppPage.render('/users')
      await user.click(await app.users.findUser(first))
      expect(await app.user.findHeading()).toBeInTheDocument()
    })
  })

  describe('a row', () => {
    it('says a verified account is verified', async () => {
      serveOnly({ username: 'meera_p', account: 'approved' })
      const page = await renderUsers()
      expect(await page.findUser('meera_p')).toHaveAccessibleName(/^meera_p Verified /)
    })

    it('says a guest is a guest', async () => {
      serveOnly({ username: 'agile-meerkat-4b8z', account: 'guest' })
      const page = await renderUsers()
      expect(await page.findUser('agile-meerkat-4b8z')).toHaveAccessibleName(
        /^agile-meerkat-4b8z Guest /,
      )
    })

    it('shows the avatar’s initials', async () => {
      serveOnly({ username: 'meera_p' })
      const page = await renderUsers()
      expect(await page.findUser('meera_p')).toHaveTextContent(/^MP/)
    })

    it('counts their matches in the locale’s numbers', async () => {
      serveOnly({ username: 'meera_p', matchCount: 1048, lastPlayedAt: '2025-09-02T09:00:00Z' })
      const page = await renderUsers()
      expect(await page.findUser('meera_p')).toHaveAccessibleName(/ 1,048 matches /)
    })

    it('counts a single match as one', async () => {
      serveOnly({ username: 'meera_p', matchCount: 1, lastPlayedAt: '2025-09-02T09:00:00Z' })
      const page = await renderUsers()
      expect(await page.findUser('meera_p')).toHaveAccessibleName(/ 1 match /)
    })

    it('says when they last played', async () => {
      serveOnly({ username: 'meera_p', matchCount: 3, lastPlayedAt: '2025-09-02T09:00:00Z' })
      const page = await renderUsers()
      expect(await page.findUser('meera_p')).toHaveAccessibleName(/ Last played Sep 2, 2025$/)
    })

    it('says when they have no matches yet', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderUsers()
      expect(await page.findUser('swift-otter-k2m7')).toHaveAccessibleName(/ No matches yet /)
    })

    it('counts no matches as 0 in the matches column', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderUsers()
      expect(await page.findUser('swift-otter-k2m7')).toHaveAccessibleName(/ 0 matches /)
    })

    it('says they haven’t played yet in the last played column', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderUsers()
      expect(await page.findUser('swift-otter-k2m7')).toHaveAccessibleName(
        / Last played Not yet$/,
      )
    })

    it('shows a long username whole', async () => {
      const long = 'the_unreasonably_long_backhand_flick_specialist_of_ravenswood_manor'
      serveOnly({ username: long })
      const page = await renderUsers()
      expect(await page.findText(long)).toBeInTheDocument()
    })
  })

  describe('next page', () => {
    it('loads from Load more', async ({ user }) => {
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      expect(await page.findUser(next)).toBeInTheDocument()
    })

    it('loads on its own once the list’s end is near', async () => {
      const page = await renderUsers()
      await page.findLoadMore()
      act(() => mockAllIsIntersecting(true))
      expect(await page.findUser(next)).toBeInTheDocument()
    })

    it('keeps the rows above it', async ({ user }) => {
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      await page.findUser(next)
      expect(page.queryUser(first)).toBeInTheDocument()
    })

    it('shows the Load more button busy while it loads', async ({ user }) => {
      server.use(users.ok({ latency: 100 }))
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      expect(await page.findLoadingMore()).toHaveAttribute('aria-busy', 'true')
    })

    it('marks the list busy while it loads', async ({ user }) => {
      server.use(users.ok({ latency: 100 }))
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      expect(await page.findList({ busy: true })).toBeInTheDocument()
    })
  })

  describe('end of the list', () => {
    it('marks the end with the total', async () => {
      server.use(users.ok({ all: allUsers.slice(0, 3) }))
      const page = await renderUsers()
      expect(await page.findText('End of list · 3 users')).toBeInTheDocument()
    })

    it('is reached after the last page', async ({ user }) => {
      server.use(users.ok({ all: allUsers.slice(0, 30) }))
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 30 users')).toBeInTheDocument()
    })
  })

  describe('empty', () => {
    it('says there are no users yet', async () => {
      server.use(users.empty())
      const page = await renderUsers()
      expect(await page.findCount('No users yet')).toBeInTheDocument()
    })

    it('says who shows up here', async () => {
      server.use(users.empty())
      const page = await renderUsers()
      expect(
        await page.findText('Players show up here once they join FortyMM and save a match.'),
      ).toBeInTheDocument()
    })
  })

  describe('first load failed', () => {
    it('says the users couldn’t load', async () => {
      server.use(users.serverError())
      const page = await renderUsers()
      expect(await page.findAlert('Couldn’t load users')).toBeInTheDocument()
    })

    it('loads them on Retry', async ({ user }) => {
      server.use(users.serverError())
      const page = await renderUsers()
      const retry = await page.findRetry()
      server.use(users.ok())
      await user.click(retry)
      expect(await page.findUser(first)).toBeInTheDocument()
    })

    it('blames the server for a malformed response', async () => {
      server.use(users.ok({ all: [{ ...fakeUser(), id: 'not-a-player-id' }] }))
      const page = await renderUsers()
      expect(await page.findAlert('Couldn’t load users')).toBeInTheDocument()
    })

    it('blames the server for a resource that isn’t a user', async () => {
      server.use(
        users.document({
          data: [{ ...userResource(fakeUser()), type: 'matches' }],
          meta: { total: 1 },
          links: { self: '/api/v1/users', next: null },
        }),
      )
      const page = await renderUsers()
      expect(await page.findAlert('Couldn’t load users')).toBeInTheDocument()
    })
  })

  describe('next page failed', () => {
    it('says more users couldn’t load', async ({ user }) => {
      server.use(users.nextPageError())
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      expect(await page.findAlert('Couldn’t load more users')).toBeInTheDocument()
    })

    it('keeps the rows already loaded', async ({ user }) => {
      server.use(users.nextPageError())
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      await page.findAlert('Couldn’t load more users')
      expect(page.queryUser(first)).toBeInTheDocument()
    })

    it('loads the next page on Retry', async ({ user }) => {
      server.use(users.nextPageError())
      const page = await renderUsers()
      await user.click(await page.findLoadMore())
      const retry = await page.findRetry()
      server.use(users.ok())
      await user.click(retry)
      expect(await page.findUser(next)).toBeInTheDocument()
    })
  })

  describe('offline', () => {
    it('says the device is offline', async () => {
      act(() => onlineManager.setOnline(false))
      const page = await renderUsers()
      expect(await page.findAlert('You’re offline')).toBeInTheDocument()
    })

    it('says so when a request gets no response', async () => {
      server.use(users.networkError())
      const page = await renderUsers()
      expect(await page.findAlert('You’re offline')).toBeInTheDocument()
    })

    it('loads the users on Try again once a request gets through', async ({ user }) => {
      server.use(users.networkError())
      const page = await renderUsers()
      const tryAgain = await page.findTryAgain()
      server.use(users.ok())
      await user.click(tryAgain)
      expect(await page.findUser(first)).toBeInTheDocument()
    })

    it('tries anyway on Try again', async ({ user }) => {
      act(() => onlineManager.setOnline(false))
      const page = await renderUsers()
      await user.click(await page.findTryAgain())
      expect(await page.findUser(first)).toBeInTheDocument()
    })

    it('keeps the users already loaded when the device goes offline', async () => {
      const page = await renderUsers()
      await page.findUser(first)
      act(() => onlineManager.setOnline(false))
      expect(await page.findUser(first)).toBeInTheDocument()
    })

    it('shows the users again once the device is back online', async () => {
      act(() => onlineManager.setOnline(false))
      const page = await renderUsers()
      await page.findTryAgain()
      act(() => onlineManager.setOnline(true))
      expect(await page.findUser(first)).toBeInTheDocument()
    })
  })
})
