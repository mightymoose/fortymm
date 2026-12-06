import { onlineManager } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { type UserEvent } from '@testing-library/user-event'
import { mockAllIsIntersecting } from 'react-intersection-observer/test-utils'
import { describe, expect } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { allPlayers, fakePlayer, playerResource, players } from '../mocks/players.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'

const first = allPlayers[0].username
// The first player of the second page.
const next = allPlayers[25].username

async function renderPlayers(path = '/players') {
  const app = await AppPage.render(path)
  return app.players
}

// Players for searching: "me" is in three usernames, in different places and cases.
const searchable = [
  fakePlayer({ username: 'agile-meerkat-4b8z' }),
  fakePlayer({ username: 'james.mercer' }),
  fakePlayer({ username: 'Meera_P' }),
  fakePlayer({ username: 'swift-otter-k2m7' }),
  fakePlayer({ username: 'tomas_r' }),
]

// Holds back the results of a search for `search` until the returned `release` is called.
function holdSearch(search: string) {
  let resolve = () => {}
  const until = new Promise<void>((settle) => (resolve = settle))
  server.use(players.heldSearch({ all: searchable, search, until }))
  return () => act(() => resolve())
}

// A list of just this player, to look at their row.
function serveOnly(...overrides: Parameters<typeof fakePlayer>) {
  server.use(players.ok({ all: [fakePlayer(...overrides)] }))
}

describe('PlayersScreen', () => {
  it('shows its heading', async () => {
    const page = await renderPlayers()
    expect(page.heading).toBeInTheDocument()
  })

  describe('first load', () => {
    it('says it is loading players', async () => {
      const page = await renderPlayers()
      expect(await page.findCount('Loading players…')).toBeInTheDocument()
    })

    it('holds the list’s place with busy skeleton rows', async () => {
      const page = await renderPlayers()
      expect(await page.findList({ busy: true })).toBeInTheDocument()
    })
  })

  describe('loaded', () => {
    it('counts every player on the server', async () => {
      const page = await renderPlayers()
      expect(await page.findCount('140 players')).toBeInTheDocument()
    })

    it('lists the players A–Z', async () => {
      const page = await renderPlayers()
      expect(await page.findPlayer(first)).toBeInTheDocument()
    })

    it('is no longer busy', async () => {
      const page = await renderPlayers()
      expect(await page.findList({ busy: false })).toBeInTheDocument()
    })

    it('shows the first page only', async () => {
      const page = await renderPlayers()
      await page.findPlayer(first)
      expect(page.queryPlayer(next)).not.toBeInTheDocument()
    })

    it('says how many of them are shown', async () => {
      const page = await renderPlayers()
      expect(await page.findText('25 of 140 shown')).toBeInTheDocument()
    })

    it('links each row to its player', async ({ user }) => {
      const app = await AppPage.render('/players')
      await user.click(await app.players.findPlayer(first))
      expect(await app.player.findHeading()).toBeInTheDocument()
    })
  })

  describe('a row', () => {
    it('starts with the username, with no avatar’s initials before it', async () => {
      serveOnly({ username: 'meera_p' })
      const page = await renderPlayers()
      expect(await page.findPlayer('meera_p')).toHaveTextContent(/^meera_p/)
    })

    it('counts their matches in the locale’s numbers', async () => {
      serveOnly({ username: 'meera_p', matchCount: 1048, lastPlayedAt: '2025-09-02T09:00:00Z' })
      const page = await renderPlayers()
      expect(await page.findPlayer('meera_p')).toHaveAccessibleName(/ 1,048 matches /)
    })

    it('counts a single match as one', async () => {
      serveOnly({ username: 'meera_p', matchCount: 1, lastPlayedAt: '2025-09-02T09:00:00Z' })
      const page = await renderPlayers()
      expect(await page.findPlayer('meera_p')).toHaveAccessibleName(/ 1 match /)
    })

    it('says when they last played', async () => {
      serveOnly({ username: 'meera_p', matchCount: 3, lastPlayedAt: '2025-09-02T09:00:00Z' })
      const page = await renderPlayers()
      expect(await page.findPlayer('meera_p')).toHaveAccessibleName(/ Last played Sep 2, 2025$/)
    })

    it('counts no matches as 0, like any other count', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderPlayers()
      expect(await page.findPlayer('swift-otter-k2m7')).toHaveAccessibleName(/ 0 matches /)
    })

    it('says when they have not played yet', async () => {
      serveOnly({ username: 'swift-otter-k2m7', matchCount: 0, lastPlayedAt: null })
      const page = await renderPlayers()
      expect(await page.findPlayer('swift-otter-k2m7')).toHaveAccessibleName(/ Not played yet$/)
    })

    it('shows a long username whole', async () => {
      const long = 'the_unreasonably_long_backhand_flick_specialist_of_ravenswood_manor'
      serveOnly({ username: long })
      const page = await renderPlayers()
      expect(await page.findText(long)).toBeInTheDocument()
    })
  })

  describe('next page', () => {
    it('loads from Load more', async ({ user }) => {
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      expect(await page.findPlayer(next)).toBeInTheDocument()
    })

    it('loads on its own once the list’s end is near', async () => {
      const page = await renderPlayers()
      await page.findLoadMore()
      act(() => mockAllIsIntersecting(true))
      expect(await page.findPlayer(next)).toBeInTheDocument()
    })

    it('keeps the rows above it', async ({ user }) => {
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      await page.findPlayer(next)
      expect(page.queryPlayer(first)).toBeInTheDocument()
    })

    it('shows the Load more button busy while it loads', async ({ user }) => {
      server.use(players.ok({ latency: 100 }))
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      expect(await page.findLoadingMore()).toHaveAttribute('aria-busy', 'true')
    })

    it('marks the list busy while it loads', async ({ user }) => {
      server.use(players.ok({ latency: 100 }))
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      expect(await page.findList({ busy: true })).toBeInTheDocument()
    })
  })

  describe('search', () => {
    it('filters the list as you type', async ({ user }) => {
      server.use(players.ok({ all: searchable }))
      const page = await renderPlayers()
      await user.type(await page.findSearchField(), 'me')
      await page.findCount('3 players match “me”')
      expect(page.queryPlayer('swift-otter-k2m7')).not.toBeInTheDocument()
    })

    it('keeps every letter typed', async ({ user }) => {
      server.use(players.ok({ all: searchable }))
      const page = await renderPlayers()
      await user.type(await page.findSearchField(), 'meerkat')
      expect(await page.findCount('1 player matches “meerkat”')).toBeInTheDocument()
    })

    it('counts the players that match', async () => {
      server.use(players.ok({ all: searchable }))
      const page = await renderPlayers('/players?q=me')
      expect(await page.findCount('3 players match “me”')).toBeInTheDocument()
    })

    it('matches ignoring case', async () => {
      server.use(players.ok({ all: searchable }))
      const page = await renderPlayers('/players?q=ME')
      expect(await page.findPlayer('Meera_P')).toBeInTheDocument()
    })

    it('marks the part of each username that matched', async () => {
      server.use(players.ok({ all: searchable }))
      const page = await renderPlayers('/players?q=me')
      expect(await page.findMarked('james.mercer')).toHaveTextContent(/^me$/)
    })

    it('ignores spaces around the search', async () => {
      const page = await renderPlayers('/players?q=%20%20')
      expect(await page.findCount('140 players')).toBeInTheDocument()
    })

    it('fills the field from the address', async () => {
      const page = await renderPlayers('/players?q=me')
      expect(await page.findSearchField()).toHaveValue('me')
    })

    it('puts the search in the address as you type', async ({ user }) => {
      server.use(players.ok({ all: searchable }))
      const app = await AppPage.render('/players')
      await user.type(await app.players.findSearchField(), 'me')
      await app.players.findCount('3 players match “me”')
      expect(app.path).toBe('/players?q=me')
    })

    it('leaves the search out of the address once the field is cleared', async ({ user }) => {
      const app = await AppPage.render('/players?q=me')
      await user.click(await app.players.findFieldClear())
      await app.players.findCount('140 players')
      expect(app.path).toBe('/players')
    })

    it('fills the field with the previous search on Back', async () => {
      server.use(players.ok({ all: searchable }))
      const app = await AppPage.render('/players?q=me', '/players?q=otter')
      await app.players.findCount('1 player matches “otter”')
      app.back()
      expect(await app.players.findSearchField()).toHaveValue('me')
    })

    it('shows the previous search’s results on Back', async () => {
      server.use(players.ok({ all: searchable }))
      const app = await AppPage.render('/players?q=me', '/players?q=otter')
      await app.players.findCount('1 player matches “otter”')
      app.back()
      expect(await app.players.findCount('3 players match “me”')).toBeInTheDocument()
    })

    it('replaces the history entry as you type rather than adding to it', async ({ user }) => {
      server.use(players.ok({ all: searchable }))
      const app = await AppPage.render('/', '/players')
      await user.type(await app.players.findSearchField(), 'me')
      await app.players.findCount('3 players match “me”')
      app.back()
      expect(await app.dashboard.findHeading()).toBeInTheDocument()
    })

    it('keeps the search on the next page', async ({ user }) => {
      const otters = Array.from({ length: 30 }, (_, i) =>
        fakePlayer({ username: `otter_${String(i).padStart(2, '0')}` }),
      )
      server.use(players.ok({ all: [...otters, ...searchable] }))
      const page = await renderPlayers('/players?q=otter')
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 31 players')).toBeInTheDocument()
    })

    describe('while a new search loads', () => {
      it('says what it is searching for', async ({ user }) => {
        holdSearch('mee')
        const page = await renderPlayers('/players?q=me')
        await page.findCount('3 players match “me”')
        await user.type(page.searchField, 'e')
        expect(await page.findCount('Searching for “mee”…')).toBeInTheDocument()
      })

      it('keeps the last search’s results', async ({ user }) => {
        holdSearch('mee')
        const page = await renderPlayers('/players?q=me')
        await page.findCount('3 players match “me”')
        await user.type(page.searchField, 'e')
        await page.findCount('Searching for “mee”…')
        expect(page.queryPlayer('james.mercer')).toBeInTheDocument()
      })

      it('marks the list busy', async ({ user }) => {
        holdSearch('mee')
        const page = await renderPlayers('/players?q=me')
        await page.findCount('3 players match “me”')
        await user.type(page.searchField, 'e')
        expect(await page.findList({ busy: true })).toBeInTheDocument()
      })

      it('shows the new results once they are in', async ({ user }) => {
        const release = holdSearch('mee')
        const page = await renderPlayers('/players?q=me')
        await page.findCount('3 players match “me”')
        await user.type(page.searchField, 'e')
        await page.findCount('Searching for “mee”…')
        release()
        expect(await page.findCount('2 players match “mee”')).toBeInTheDocument()
      })
    })

    describe('the field’s clear button', () => {
      it('isn’t there while the field is empty', async () => {
        const page = await renderPlayers()
        await page.findSearchField()
        expect(page.queryFieldClear()).not.toBeInTheDocument()
      })

      it('shows every player again', async ({ user }) => {
        server.use(players.ok({ all: searchable }))
        const page = await renderPlayers('/players?q=me')
        await user.click(await page.findFieldClear())
        expect(await page.findCount('5 players')).toBeInTheDocument()
      })

      it('empties the field', async ({ user }) => {
        const page = await renderPlayers('/players?q=me')
        await user.click(await page.findFieldClear())
        expect(page.searchField).toHaveValue('')
      })
    })

    describe('no results', () => {
      it('says no players match', async () => {
        const page = await renderPlayers('/players?q=zzq')
        expect(await page.findCount('No players match “zzq”')).toBeInTheDocument()
      })

      it('shows every player again on Clear search', async ({ user }) => {
        const page = await renderPlayers('/players?q=zzq')
        await user.click(await page.findNoResultsClear())
        expect(await page.findCount('140 players')).toBeInTheDocument()
      })

      it('returns focus to the field on Clear search', async ({ user }) => {
        const page = await renderPlayers('/players?q=zzq')
        await user.click(await page.findNoResultsClear())
        await page.findCount('140 players')
        expect(page.searchField).toHaveFocus()
      })
    })

    it('loads a new search after one failed', async ({ user }) => {
      server.use(players.serverError())
      const page = await renderPlayers('/players?q=me')
      await page.findAlert('Couldn’t load players')
      server.use(players.ok({ all: searchable }))
      await user.type(page.searchField, 'e')
      expect(await page.findCount('2 players match “mee”')).toBeInTheDocument()
    })

    describe('offline', () => {
      it('is disabled', async () => {
        const page = await renderPlayers()
        await page.findPlayer(first)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toBeDisabled()
      })

      it('says search needs a connection', async () => {
        const page = await renderPlayers()
        await page.findPlayer(first)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toHaveAccessibleDescription('Search needs a connection.')
      })

      it('keeps the results already loaded', async () => {
        server.use(players.ok({ all: searchable }))
        const page = await renderPlayers('/players?q=me')
        await page.findCount('3 players match “me”')
        act(() => onlineManager.setOnline(false))
        expect(page.queryPlayer('james.mercer')).toBeInTheDocument()
      })
    })
  })

  describe('end of the list', () => {
    it('marks the end with the total', async () => {
      server.use(players.ok({ all: allPlayers.slice(0, 3) }))
      const page = await renderPlayers()
      expect(await page.findText('End of list · 3 players')).toBeInTheDocument()
    })

    it('is reached after the last page', async ({ user }) => {
      server.use(players.ok({ all: allPlayers.slice(0, 30) }))
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 30 players')).toBeInTheDocument()
    })
  })

  describe('empty', () => {
    it('says there are no players yet', async () => {
      server.use(players.empty())
      const page = await renderPlayers()
      expect(await page.findCount('No players yet')).toBeInTheDocument()
    })

    it('says who shows up here', async () => {
      server.use(players.empty())
      const page = await renderPlayers()
      expect(
        await page.findText('Players show up here once they join FortyMM and save a match.'),
      ).toBeInTheDocument()
    })
  })

  describe('first load failed', () => {
    it('says the players couldn’t load', async () => {
      server.use(players.serverError())
      const page = await renderPlayers()
      expect(await page.findAlert('Couldn’t load players')).toBeInTheDocument()
    })

    it('loads them on Retry', async ({ user }) => {
      server.use(players.serverError())
      const page = await renderPlayers()
      const retry = await page.findRetry()
      server.use(players.ok())
      await user.click(retry)
      expect(await page.findPlayer(first)).toBeInTheDocument()
    })

    it('blames the server for a malformed response', async () => {
      server.use(players.ok({ all: [{ ...fakePlayer(), id: 'not-a-player-id' }] }))
      const page = await renderPlayers()
      expect(await page.findAlert('Couldn’t load players')).toBeInTheDocument()
    })

    it('blames the server for a resource that isn’t a player', async () => {
      server.use(
        players.document({
          data: [{ ...playerResource(fakePlayer()), type: 'matches' }],
          meta: { page: { total: 1 } },
          links: { self: '/api/v1/players', next: null },
        }),
      )
      const page = await renderPlayers()
      expect(await page.findAlert('Couldn’t load players')).toBeInTheDocument()
    })
  })

  describe('preload failed', () => {
    it('loads the players on arriving', async ({ user }) => {
      server.use(players.serverError())
      const app = await AppPage.render('/settings')
      const link = await app.layout.findSidebarLink('Players')
      const answered = new Promise((settle) => server.events.on('response:mocked', settle))
      await user.hover(link)
      await act(() => answered)
      server.use(players.ok())
      await user.click(link)
      expect(await app.players.findPlayer(first)).toBeInTheDocument()
    })
  })

  describe('next page failed', () => {
    it('says more players couldn’t load', async ({ user }) => {
      server.use(players.nextPageError())
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      expect(await page.findAlert('Couldn’t load more players')).toBeInTheDocument()
    })

    it('keeps the rows already loaded', async ({ user }) => {
      server.use(players.nextPageError())
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      await page.findAlert('Couldn’t load more players')
      expect(page.queryPlayer(first)).toBeInTheDocument()
    })

    it('loads the next page on Retry', async ({ user }) => {
      server.use(players.nextPageError())
      const page = await renderPlayers()
      await user.click(await page.findLoadMore())
      const retry = await page.findRetry()
      server.use(players.ok())
      await user.click(retry)
      expect(await page.findPlayer(next)).toBeInTheDocument()
    })

    describe('while Retry loads it', () => {
      // A failed next page, then its Retry held until the returned `release`; with `fails`, it
      // fails again.
      async function retryHeld({ user }: { user: UserEvent }, { fails = false } = {}) {
        server.use(players.nextPageError())
        const page = await renderPlayers()
        await user.click(await page.findLoadMore())
        const retry = await page.findRetry()
        let resolve = () => {}
        const until = new Promise<void>((settle) => (resolve = settle))
        server.use(players.heldNextPage({ until, fails }))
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
        expect(page.queryAlert('Couldn’t load more players')).not.toBeInTheDocument()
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
        expect(await page.findPlayer(next)).toBeInTheDocument()
      })

      it('shows the error again if it fails', async ({ user }) => {
        const { page, release } = await retryHeld({ user }, { fails: true })
        await page.findLoadingMore()
        release()
        expect(await page.findAlert('Couldn’t load more players')).toBeInTheDocument()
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
      const page = await renderPlayers()
      expect(await page.findAlert('You’re offline')).toBeInTheDocument()
    })

    it('says so when a request gets no response', async () => {
      server.use(players.networkError())
      const page = await renderPlayers()
      expect(await page.findAlert('You’re offline')).toBeInTheDocument()
    })

    it('loads the players on Try again once a request gets through', async ({ user }) => {
      server.use(players.networkError())
      const page = await renderPlayers()
      const tryAgain = await page.findTryAgain()
      server.use(players.ok())
      await user.click(tryAgain)
      expect(await page.findPlayer(first)).toBeInTheDocument()
    })

    it('tries anyway on Try again', async ({ user }) => {
      act(() => onlineManager.setOnline(false))
      const page = await renderPlayers()
      await user.click(await page.findTryAgain())
      expect(await page.findPlayer(first)).toBeInTheDocument()
    })

    it('keeps the players already loaded when the device goes offline', async () => {
      const page = await renderPlayers()
      await page.findPlayer(first)
      act(() => onlineManager.setOnline(false))
      expect(await page.findPlayer(first)).toBeInTheDocument()
    })

    it('says the rest will load once back online, at the end of the list', async () => {
      const page = await renderPlayers()
      await page.findPlayer(first)
      act(() => onlineManager.setOnline(false))
      expect(
        await page.findText('You’re offline. More players will load when you’re back online.'),
      ).toBeInTheDocument()
    })

    it('has no Load more while offline', async () => {
      const page = await renderPlayers()
      await page.findLoadMore()
      act(() => onlineManager.setOnline(false))
      await page.findText('You’re offline. More players will load when you’re back online.')
      expect(page.queryLoadMore()).not.toBeInTheDocument()
    })

    it('loads the next page reached offline once back online', async () => {
      const page = await renderPlayers()
      await page.findPlayer(first)
      act(() => onlineManager.setOnline(false))
      act(() => mockAllIsIntersecting(true))
      act(() => onlineManager.setOnline(true))
      expect(await page.findPlayer(next)).toBeInTheDocument()
    })

    it('shows the players again once the device is back online', async () => {
      act(() => onlineManager.setOnline(false))
      const page = await renderPlayers()
      await page.findTryAgain()
      act(() => onlineManager.setOnline(true))
      expect(await page.findPlayer(first)).toBeInTheDocument()
    })
  })
})
