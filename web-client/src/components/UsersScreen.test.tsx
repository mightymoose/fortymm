import { onlineManager } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { type UserEvent } from '@testing-library/user-event'
import { mockAllIsIntersecting } from 'react-intersection-observer/test-utils'
import { describe, expect } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { allUsers, fakeUser, userResource, users } from '../mocks/users.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'

const first = allUsers[0].username
// The first user of the second page.
const next = allUsers[25].username

async function renderUsers(path = '/users') {
  const app = await AppPage.render(path)
  return app.users
}

// Users for searching: "me" is in three usernames, in different places and cases.
const searchable = [
  fakeUser({ username: 'agile-meerkat-4b8z' }),
  fakeUser({ username: 'james.mercer' }),
  fakeUser({ username: 'Meera_P' }),
  fakeUser({ username: 'swift-otter-k2m7' }),
  fakeUser({ username: 'tomas_r' }),
]

// Holds back the results of a search for `search` until the returned `release` is called.
function holdSearch(search: string) {
  let resolve = () => {}
  const until = new Promise<void>((settle) => (resolve = settle))
  server.use(users.heldSearch({ all: searchable, search, until }))
  return () => act(() => resolve())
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

    it('says nothing about a guest’s account', async () => {
      serveOnly({ username: 'agile-meerkat-4b8z', account: 'guest' })
      const page = await renderUsers()
      expect(await page.findUser('agile-meerkat-4b8z')).not.toHaveTextContent(/Guest/)
    })

    it('starts with the username, with no avatar’s initials before it', async () => {
      serveOnly({ username: 'meera_p' })
      const page = await renderUsers()
      expect(await page.findUser('meera_p')).toHaveTextContent(/^meera_p/)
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

    it('counts no matches as 0, like any other count', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderUsers()
      expect(await page.findUser('swift-otter-k2m7')).toHaveAccessibleName(/ 0 matches /)
    })

    it('says when they have not played yet', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderUsers()
      expect(await page.findUser('swift-otter-k2m7')).toHaveAccessibleName(/ Not played yet$/)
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

  describe('search', () => {
    it('filters the list as you type', async ({ user }) => {
      server.use(users.ok({ all: searchable }))
      const page = await renderUsers()
      await user.type(await page.findSearchField(), 'me')
      await page.findCount('3 users match “me”')
      expect(page.queryUser('swift-otter-k2m7')).not.toBeInTheDocument()
    })

    it('keeps every letter typed', async ({ user }) => {
      server.use(users.ok({ all: searchable }))
      const page = await renderUsers()
      await user.type(await page.findSearchField(), 'meerkat')
      expect(await page.findCount('1 user matches “meerkat”')).toBeInTheDocument()
    })

    it('counts the users that match', async () => {
      server.use(users.ok({ all: searchable }))
      const page = await renderUsers('/users?q=me')
      expect(await page.findCount('3 users match “me”')).toBeInTheDocument()
    })

    it('matches ignoring case', async () => {
      server.use(users.ok({ all: searchable }))
      const page = await renderUsers('/users?q=ME')
      expect(await page.findUser('Meera_P')).toBeInTheDocument()
    })

    it('marks the part of each username that matched', async () => {
      server.use(users.ok({ all: searchable }))
      const page = await renderUsers('/users?q=me')
      expect(await page.findMarked('james.mercer')).toHaveTextContent(/^me$/)
    })

    it('ignores spaces around the search', async () => {
      const page = await renderUsers('/users?q=%20%20')
      expect(await page.findCount('140 users')).toBeInTheDocument()
    })

    it('fills the field from the address', async () => {
      const page = await renderUsers('/users?q=me')
      expect(await page.findSearchField()).toHaveValue('me')
    })

    it('puts the search in the address as you type', async ({ user }) => {
      server.use(users.ok({ all: searchable }))
      const app = await AppPage.render('/users')
      await user.type(await app.users.findSearchField(), 'me')
      await app.users.findCount('3 users match “me”')
      expect(app.path).toBe('/users?q=me')
    })

    it('leaves the search out of the address once the field is cleared', async ({ user }) => {
      const app = await AppPage.render('/users?q=me')
      await user.click(await app.users.findFieldClear())
      await app.users.findCount('140 users')
      expect(app.path).toBe('/users')
    })

    it('fills the field with the previous search on Back', async () => {
      server.use(users.ok({ all: searchable }))
      const app = await AppPage.render('/users?q=me', '/users?q=otter')
      await app.users.findCount('1 user matches “otter”')
      app.back()
      expect(await app.users.findSearchField()).toHaveValue('me')
    })

    it('shows the previous search’s results on Back', async () => {
      server.use(users.ok({ all: searchable }))
      const app = await AppPage.render('/users?q=me', '/users?q=otter')
      await app.users.findCount('1 user matches “otter”')
      app.back()
      expect(await app.users.findCount('3 users match “me”')).toBeInTheDocument()
    })

    it('replaces the history entry as you type rather than adding to it', async ({ user }) => {
      server.use(users.ok({ all: searchable }))
      const app = await AppPage.render('/', '/users')
      await user.type(await app.users.findSearchField(), 'me')
      await app.users.findCount('3 users match “me”')
      app.back()
      expect(await app.dashboard.findHeading()).toBeInTheDocument()
    })

    it('keeps the search on the next page', async ({ user }) => {
      const otters = Array.from({ length: 30 }, (_, i) =>
        fakeUser({ username: `otter_${String(i).padStart(2, '0')}` }),
      )
      server.use(users.ok({ all: [...otters, ...searchable] }))
      const page = await renderUsers('/users?q=otter')
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 31 users')).toBeInTheDocument()
    })

    describe('while a new search loads', () => {
      it('says what it is searching for', async ({ user }) => {
        holdSearch('mee')
        const page = await renderUsers('/users?q=me')
        await page.findCount('3 users match “me”')
        await user.type(page.searchField, 'e')
        expect(await page.findCount('Searching for “mee”…')).toBeInTheDocument()
      })

      it('keeps the last search’s results', async ({ user }) => {
        holdSearch('mee')
        const page = await renderUsers('/users?q=me')
        await page.findCount('3 users match “me”')
        await user.type(page.searchField, 'e')
        await page.findCount('Searching for “mee”…')
        expect(page.queryUser('james.mercer')).toBeInTheDocument()
      })

      it('marks the list busy', async ({ user }) => {
        holdSearch('mee')
        const page = await renderUsers('/users?q=me')
        await page.findCount('3 users match “me”')
        await user.type(page.searchField, 'e')
        expect(await page.findList({ busy: true })).toBeInTheDocument()
      })

      it('shows the new results once they are in', async ({ user }) => {
        const release = holdSearch('mee')
        const page = await renderUsers('/users?q=me')
        await page.findCount('3 users match “me”')
        await user.type(page.searchField, 'e')
        await page.findCount('Searching for “mee”…')
        release()
        expect(await page.findCount('2 users match “mee”')).toBeInTheDocument()
      })
    })

    describe('the field’s clear button', () => {
      it('isn’t there while the field is empty', async () => {
        const page = await renderUsers()
        await page.findSearchField()
        expect(page.queryFieldClear()).not.toBeInTheDocument()
      })

      it('shows every user again', async ({ user }) => {
        server.use(users.ok({ all: searchable }))
        const page = await renderUsers('/users?q=me')
        await user.click(await page.findFieldClear())
        expect(await page.findCount('5 users')).toBeInTheDocument()
      })

      it('empties the field', async ({ user }) => {
        const page = await renderUsers('/users?q=me')
        await user.click(await page.findFieldClear())
        expect(page.searchField).toHaveValue('')
      })
    })

    describe('no results', () => {
      it('says no users match', async () => {
        const page = await renderUsers('/users?q=zzq')
        expect(await page.findCount('No users match “zzq”')).toBeInTheDocument()
      })

      it('shows every user again on Clear search', async ({ user }) => {
        const page = await renderUsers('/users?q=zzq')
        await user.click(await page.findNoResultsClear())
        expect(await page.findCount('140 users')).toBeInTheDocument()
      })

      it('returns focus to the field on Clear search', async ({ user }) => {
        const page = await renderUsers('/users?q=zzq')
        await user.click(await page.findNoResultsClear())
        await page.findCount('140 users')
        expect(page.searchField).toHaveFocus()
      })
    })

    it('loads a new search after one failed', async ({ user }) => {
      server.use(users.serverError())
      const page = await renderUsers('/users?q=me')
      await page.findAlert('Couldn’t load users')
      server.use(users.ok({ all: searchable }))
      await user.type(page.searchField, 'e')
      expect(await page.findCount('2 users match “mee”')).toBeInTheDocument()
    })

    describe('offline', () => {
      it('is disabled', async () => {
        const page = await renderUsers()
        await page.findUser(first)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toBeDisabled()
      })

      it('says search needs a connection', async () => {
        const page = await renderUsers()
        await page.findUser(first)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toHaveAccessibleDescription('Search needs a connection.')
      })

      it('keeps the results already loaded', async () => {
        server.use(users.ok({ all: searchable }))
        const page = await renderUsers('/users?q=me')
        await page.findCount('3 users match “me”')
        act(() => onlineManager.setOnline(false))
        expect(page.queryUser('james.mercer')).toBeInTheDocument()
      })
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

  describe('preload failed', () => {
    it('loads the users on arriving', async ({ user }) => {
      server.use(users.serverError())
      const app = await AppPage.render('/settings')
      const link = await app.layout.findSidebarLink('Users')
      const answered = new Promise((settle) => server.events.on('response:mocked', settle))
      await user.hover(link)
      await act(() => answered)
      server.use(users.ok())
      await user.click(link)
      expect(await app.users.findUser(first)).toBeInTheDocument()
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

    describe('while Retry loads it', () => {
      // A failed next page, then its Retry held until the returned `release`; with `fails`, it
      // fails again.
      async function retryHeld({ user }: { user: UserEvent }, { fails = false } = {}) {
        server.use(users.nextPageError())
        const page = await renderUsers()
        await user.click(await page.findLoadMore())
        const retry = await page.findRetry()
        let resolve = () => {}
        const until = new Promise<void>((settle) => (resolve = settle))
        server.use(users.heldNextPage({ until, fails }))
        retry.focus()
        await user.keyboard('{Enter}')
        return { page, release: () => act(() => resolve()) }
      }

      it('shows the Load more button busy, as any next page', async ({ user }) => {
        const { page } = await retryHeld({ user })
        expect(await page.findLoadingMore()).toHaveAttribute('aria-busy', 'true')
      })

      it('takes the error away', async ({ user }) => {
        const { page } = await retryHeld({ user })
        await page.findLoadingMore()
        expect(page.queryAlert('Couldn’t load more users')).not.toBeInTheDocument()
      })

      it('marks the list busy', async ({ user }) => {
        const { page } = await retryHeld({ user })
        expect(await page.findList({ busy: true })).toBeInTheDocument()
      })

      it('moves focus from Retry to the Load more button', async ({ user }) => {
        const { page } = await retryHeld({ user })
        expect(await page.findLoadingMore()).toHaveFocus()
      })

      it('shows the next page once it is in', async ({ user }) => {
        const { page, release } = await retryHeld({ user })
        await page.findLoadingMore()
        release()
        expect(await page.findUser(next)).toBeInTheDocument()
      })

      it('shows the error again if it fails', async ({ user }) => {
        const { page, release } = await retryHeld({ user }, { fails: true })
        await page.findLoadingMore()
        release()
        expect(await page.findAlert('Couldn’t load more users')).toBeInTheDocument()
      })

      it('moves focus back to Retry if it fails', async ({ user }) => {
        const { page, release } = await retryHeld({ user }, { fails: true })
        await page.findLoadingMore()
        release()
        expect(await page.findRetry()).toHaveFocus()
      })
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

    it('says the rest will load once back online, at the end of the list', async () => {
      const page = await renderUsers()
      await page.findUser(first)
      act(() => onlineManager.setOnline(false))
      expect(
        await page.findText('You’re offline. More users will load when you’re back online.'),
      ).toBeInTheDocument()
    })

    it('has no Load more while offline', async () => {
      const page = await renderUsers()
      await page.findLoadMore()
      act(() => onlineManager.setOnline(false))
      await page.findText('You’re offline. More users will load when you’re back online.')
      expect(page.queryLoadMore()).not.toBeInTheDocument()
    })

    it('loads the next page reached offline once back online', async () => {
      const page = await renderUsers()
      await page.findUser(first)
      act(() => onlineManager.setOnline(false))
      act(() => mockAllIsIntersecting(true))
      act(() => onlineManager.setOnline(true))
      expect(await page.findUser(next)).toBeInTheDocument()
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
