import { onlineManager } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { mockAllIsIntersecting } from 'react-intersection-observer/test-utils'
import { afterAll, beforeAll, beforeEach, describe, expect, vi } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { whoami } from '../device/whoami.ts'
import { allMatches, fakeMatch, fakePlayer, matches, matchResource } from '../mocks/matches.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'

// jsdom has no IndexedDB or Web Locks, so the device's identity is stood in for here: by default
// it has none, as in a browser with no WebCrypto; a test that needs one says so (asMe).
vi.mock('../device/whoami.ts')

// Rows say when a match was played relative to now, so now is fixed.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-28T15:00:00Z') })
})
afterAll(() => {
  vi.useRealTimers()
})

const me = fakePlayer('meera_p')
const lin = fakePlayer('lin.chen')
const tomas = fakePlayer('tomas_r')
const dk = fakePlayer('dkowalski')
const jb = fakePlayer('jbaptiste')
const rosa = fakePlayer('rosa.m')
const lynx = fakePlayer('quiet-lynx-0p3d')
const heron = fakePlayer('brave-heron-91tq')
const wes = fakePlayer('wes_okafor')
const otter = fakePlayer('swift-otter-k2m7')
const long = fakePlayer('the_unreasonably_long_backhand_flick_specialist_of_ravenswood_manor')

// A match of every status, newest first. Each row is found by its players (" tomas_r Games").
const world = [
  fakeMatch({
    sides: [[me], [tomas]],
    status: 'scoring',
    games: [1, 0],
    bestOf: 3,
    rated: false,
    playedAt: '2026-11-28T14:25:00Z',
  }),
  fakeMatch({
    sides: [[me], [dk]],
    status: 'awaitingSignature',
    from: [me],
    games: [3, 2],
    bestOf: 5,
    rated: true,
    playedAt: '2026-11-28T13:00:00Z',
  }),
  fakeMatch({
    sides: [[lin], [me]],
    status: 'official',
    games: [3, 1],
    bestOf: 5,
    rated: true,
    playedAt: '2026-11-27T19:40:00Z',
  }),
  fakeMatch({
    sides: [
      [me, lin],
      [tomas, jb],
    ],
    status: 'awaitingSignature',
    from: [tomas],
    games: [3, 0],
    playedAt: '2026-11-24T18:30:00Z',
  }),
  fakeMatch({
    sides: [[me], [rosa]],
    status: 'corrected',
    games: [3, 2],
    playedAt: '2026-11-22T11:15:00Z',
  }),
  fakeMatch({
    sides: [[me], [lynx]],
    status: 'notApplied:closed',
    games: [2, 3],
    playedAt: '2026-11-20T20:10:00Z',
  }),
  fakeMatch({
    sides: [[dk], [heron]],
    status: 'closed',
    bestOf: 5,
    rated: true,
    playedAt: '2026-11-18T19:00:00Z',
  }),
  fakeMatch({
    sides: [[wes], [me]],
    status: 'notApplied:superseded',
    games: [3, 1],
    playedAt: '2026-11-16T19:00:00Z',
  }),
  fakeMatch({
    sides: [[otter], [me]],
    status: 'notApplied:notAllowed',
    games: [3, 1],
    playedAt: '2026-11-14T19:00:00Z',
  }),
  fakeMatch({
    sides: [[long], [dk]],
    status: 'official',
    games: [3, 0],
    playedAt: '2025-10-14T19:00:00Z',
  }),
]

// The device's identity is `me`'s.
function asMe() {
  vi.mocked(whoami).mockResolvedValue({
    ok: true,
    identity: {
      accountId: 'ab'.repeat(32),
      playerId: me.id,
      username: me.username,
      usernameConfirmed: false,
      account: 'guest',
    },
  })
}

beforeEach(() => {
  vi.mocked(whoami).mockResolvedValue({ ok: false, reason: 'storage-unavailable' })
})

async function renderMatches(path = '/matches') {
  const app = await AppPage.render(path)
  return app.matches
}

function serveWorld() {
  server.use(matches.ok({ all: world }))
}

// Holds back the results of a search for `search` until the returned `release` is called.
function holdSearch(search: string) {
  let resolve = () => {}
  const until = new Promise<void>((settle) => (resolve = settle))
  server.use(matches.heldSearch({ all: world, search, until }))
  return () => act(() => resolve())
}

// The newest of the default 41 matches, by its sides (" meera_p Games won: 3 versus tomas_r").
const [newestA, newestB] = allMatches[0].sides.map(
  (side) => `${side.players.map((p) => p.username).join(' / ')} Games won: ${side.gamesWon ?? 0}`,
)
const firstOf41 = ` ${newestA} versus ${newestB}`

describe('MatchesScreen', () => {
  it('shows its heading', async () => {
    const page = await renderMatches()
    expect(await page.findHeading()).toBeInTheDocument()
  })

  // React reveals the screen and the list together if the first page comes in soon after the
  // device's identity, so the first page is held back to see what is there before it.
  describe('first load', () => {
    it('says it is loading matches', async () => {
      server.use(matches.ok({ latency: 1000 }))
      const page = await renderMatches()
      expect(await page.findCount('Loading matches…')).toBeInTheDocument()
    })

    it('holds the list’s place with busy skeleton rows', async () => {
      server.use(matches.ok({ latency: 1000 }))
      const page = await renderMatches()
      expect(await page.findList({ busy: true })).toBeInTheDocument()
    })
  })

  describe('loaded', () => {
    it('counts every match on the server', async () => {
      const page = await renderMatches()
      expect(await page.findCount('41 matches')).toBeInTheDocument()
    })

    it('lists the newest match first', async () => {
      const page = await renderMatches()
      expect(await page.findMatch(firstOf41)).toBeInTheDocument()
    })

    it('is no longer busy', async () => {
      const page = await renderMatches()
      expect(await page.findList({ busy: false })).toBeInTheDocument()
    })

    it('says how many of them are shown', async () => {
      const page = await renderMatches()
      expect(await page.findText('25 of 41 shown')).toBeInTheDocument()
    })

    it('links each row to its match', async ({ user }) => {
      const app = await AppPage.render('/matches')
      await user.click(await app.matches.findMatch(firstOf41))
      expect(await app.match.findHeading()).toBeInTheDocument()
    })
  })

  describe('a row', () => {
    it('says a match’s scores are being entered, how long it is, and when it was played', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' tomas_r Games')).toHaveAccessibleName(
        'Scores being entered Best of 3 · Unrated 35 minutes ago meera_p Games won: 1 versus tomas_r Games won: 0',
      )
    })

    it('says a match needs your signature when it waits on this device’s player', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' dkowalski Games won: 2')).toHaveAccessibleName(
        /^Needs your signature Best of 5 · Rated 2 hours ago /,
      )
    })

    it('says whose signature a match waits for when it isn’t this device’s', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' dkowalski Games won: 2')).toHaveAccessibleName(
        /^Waiting for meera_p to sign /,
      )
    })

    it('joins a pair’s players', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch('tomas_r / jbaptiste')).toHaveAccessibleName(
        'Waiting for tomas_r to sign Best of 5 · Rated Nov 24 meera_p / lin.chen Games won: 3 versus tomas_r / jbaptiste Games won: 0',
      )
    })

    it('gives the time of a match played yesterday', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' lin.chen Games won: 3 versus meera_p')).toHaveAccessibleName(
        /^Official Best of 5 · Rated yesterday at 7:40\sPM /,
      )
    })

    it('makes an official result’s winner strong', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(
        (await page.findName(' lin.chen Games won: 3 versus meera_p', 'lin.chen')).closest('strong'),
      ).not.toBeNull()
    })

    it('doesn’t make an official result’s loser strong', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(
        (await page.findName(' lin.chen Games won: 3 versus meera_p', 'meera_p')).closest('strong'),
      ).toBeNull()
    })

    it('says an official result was corrected, and what it replaced', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' rosa.m ')).toHaveAccessibleName(
        /^Official · corrected .* rosa\.m Games won: 2 Replaced an earlier result of 2–3\.$/,
      )
    })

    it('makes a corrected result’s winner strong', async () => {
      serveWorld()
      const page = await renderMatches()
      expect((await page.findName(' rosa.m ', 'meera_p')).closest('strong')).not.toBeNull()
    })

    it('doesn’t make the leader strong while signatures are awaited', async () => {
      serveWorld()
      const page = await renderMatches()
      expect((await page.findName(' dkowalski Games won: 2', 'meera_p')).closest('strong')).toBeNull()
    })

    it('says a result wasn’t applied because the match was closed first', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' quiet-lynx-0p3d ')).toHaveAccessibleName(
        /^Not applied .* The match was closed before this result took effect\.$/,
      )
    })

    it('says a result wasn’t applied because something else became official', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' wes_okafor ')).toHaveAccessibleName(
        /^Not applied .* Something else became official first\.$/,
      )
    })

    it('says a result wasn’t applied because only an official can change it', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' swift-otter-k2m7 ')).toHaveAccessibleName(
        /^Not applied .* Only an official can change this result\.$/,
      )
    })

    it('doesn’t make a result that wasn’t applied strong', async () => {
      serveWorld()
      const page = await renderMatches()
      expect((await page.findName(' wes_okafor ', 'wes_okafor')).closest('strong')).toBeNull()
    })

    it('says a match was closed without a result, and shows no games', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' brave-heron-91tq')).toHaveAccessibleName(
        'Closed Best of 5 · Rated Nov 18 dkowalski versus brave-heron-91tq Closed without a result.',
      )
    })

    it('gives the year of a match from another year', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(long.username)).toHaveAccessibleName(/ Oct 14, 2025 /)
    })

    it('shows a long username whole', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findText(long.username)).toBeInTheDocument()
    })
  })

  describe('next page', () => {
    it('loads from Load more', async ({ user }) => {
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 41 matches')).toBeInTheDocument()
    })

    it('loads on its own once the list’s end is near', async () => {
      const page = await renderMatches()
      await page.findLoadMore()
      act(() => mockAllIsIntersecting(true))
      expect(await page.findText('End of list · 41 matches')).toBeInTheDocument()
    })

    it('keeps the rows above it', async ({ user }) => {
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      await page.findText('End of list · 41 matches')
      expect(page.queryMatch(firstOf41)).toBeInTheDocument()
    })

    it('shows the Load more button busy while it loads', async ({ user }) => {
      server.use(matches.ok({ latency: 100 }))
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      expect(await page.findLoadingMore()).toHaveAttribute('aria-busy', 'true')
    })

    it('marks the list busy while it loads', async ({ user }) => {
      server.use(matches.ok({ latency: 100 }))
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      expect(await page.findList({ busy: true })).toBeInTheDocument()
    })
  })

  describe('state filter', () => {
    it('starts on All', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findChip('All')).toHaveAttribute('aria-pressed', 'true')
    })

    it('shows only official matches, corrected ones too, on Official', async ({ user }) => {
      serveWorld()
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findChip('Official'))
      expect(await page.findCount('3 matches')).toBeInTheDocument()
    })

    it('puts the chip in the address', async ({ user }) => {
      serveWorld()
      const app = await AppPage.render('/matches')
      await user.click(await app.matches.findChip('Official'))
      await app.matches.findCount('3 matches')
      expect(app.path).toBe('/matches?state=official')
    })

    it('reads the chip from the address', async () => {
      serveWorld()
      const page = await renderMatches('/matches?state=official')
      expect(await page.findChip('Official')).toHaveAttribute('aria-pressed', 'true')
    })

    it('goes back to the last chip on Back', async () => {
      serveWorld()
      const app = await AppPage.render('/matches', '/matches?state=official')
      await app.matches.findCount('3 matches')
      app.back()
      expect(await app.matches.findCount('10 matches')).toBeInTheDocument()
    })

    it('shows every match again on All', async ({ user }) => {
      serveWorld()
      const page = await renderMatches('/matches?state=official')
      await page.findCount('3 matches')
      await user.click(await page.findChip('All'))
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    it('shows every match again when the chip on is pressed again', async ({ user }) => {
      serveWorld()
      const page = await renderMatches('/matches?state=official')
      await page.findCount('3 matches')
      await user.click(await page.findChip('Official'))
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    it('says it is loading while a chip’s matches load', async ({ user }) => {
      server.use(matches.ok({ all: world, latency: 100 }))
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findChip('Official'))
      expect(await page.findCount('Loading matches…')).toBeInTheDocument()
    })

    it('keeps the last rows while a chip’s matches load', async ({ user }) => {
      server.use(matches.ok({ all: world, latency: 100 }))
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findChip('Official'))
      await page.findCount('Loading matches…')
      expect(page.queryMatch(' tomas_r Games')).toBeInTheDocument()
    })

    it('has no Needs my signature chip without the device’s identity', async () => {
      serveWorld()
      const page = await renderMatches()
      await page.findChip('Official')
      expect(page.queryChips()).not.toHaveTextContent('Needs my signature')
    })

    it('counts the matches waiting on this device’s player', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      expect(await page.findChip('Needs my signature 1')).toBeInTheDocument()
    })

    it('shows only the matches waiting on this device’s player on Needs my signature', async ({
      user,
    }) => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findChip(/^Needs my signature/))
      expect(await page.findCount('1 match')).toBeInTheDocument()
    })

    it('switches the other chip off when one goes on', async ({ user }) => {
      asMe()
      serveWorld()
      const page = await renderMatches('/matches?state=official')
      await page.findCount('3 matches')
      await user.click(await page.findChip(/^Needs my signature/))
      expect(await page.findChip('Official')).toHaveAttribute('aria-pressed', 'false')
    })

    it('ignores Needs my signature in the address without the device’s identity', async () => {
      serveWorld()
      const page = await renderMatches('/matches?state=needs-my-signature')
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    it('filters with the search together', async () => {
      serveWorld()
      const page = await renderMatches('/matches?q=lin&state=official')
      expect(await page.findCount('1 match with a player matching “lin”')).toBeInTheDocument()
    })

    it('keeps the search and the chip on the next page', async ({ user }) => {
      const otters = Array.from({ length: 30 }, (_, i) =>
        fakeMatch({ sides: [[fakePlayer(`otter_${i}`)], [lin]], status: 'official' }),
      )
      server.use(matches.ok({ all: [...otters, ...world] }))
      const page = await renderMatches('/matches?q=otter&state=official')
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 30 matches')).toBeInTheDocument()
    })

    it('says no official matches have a player matching the search', async () => {
      serveWorld()
      const page = await renderMatches('/matches?q=lynx&state=official')
      expect(
        await page.findCount('No official matches with a player matching “lynx”'),
      ).toBeInTheDocument()
    })

    it('shows every match again on Show all matches', async ({ user }) => {
      server.use(matches.ok({ all: world.filter((m) => m.status.kind !== 'official') }))
      const page = await renderMatches('/matches?state=official')
      await user.click(await page.findShowAll())
      expect(await page.findCount('7 matches')).toBeInTheDocument()
    })
  })

  describe('search', () => {
    it('filters the list as you type', async ({ user }) => {
      serveWorld()
      const page = await renderMatches()
      await user.type(await page.findSearchField(), 'lin')
      await page.findCount('2 matches with a player matching “lin”')
      expect(page.queryMatch(' tomas_r Games')).not.toBeInTheDocument()
    })

    it('matches any player of either side, ignoring case', async () => {
      serveWorld()
      const page = await renderMatches('/matches?q=JBAP')
      expect(await page.findMatch('tomas_r / jbaptiste')).toBeInTheDocument()
    })

    it('marks the part of each username that matched', async () => {
      serveWorld()
      const page = await renderMatches('/matches?q=li')
      expect(await page.findMarked('tomas_r / jbaptiste')).toHaveTextContent(/^li$/)
    })

    it('fills the field from the address', async () => {
      const page = await renderMatches('/matches?q=lin')
      expect(await page.findSearchField()).toHaveValue('lin')
    })

    it('puts the search in the address as you type, beside the chip', async ({ user }) => {
      serveWorld()
      const app = await AppPage.render('/matches?state=official')
      await user.type(await app.matches.findSearchField(), 'lin')
      await app.matches.findCount('1 match with a player matching “lin”')
      expect(app.path).toBe('/matches?state=official&q=lin')
    })

    it('replaces the history entry as you type rather than adding to it', async ({ user }) => {
      serveWorld()
      const app = await AppPage.render('/', '/matches')
      await user.type(await app.matches.findSearchField(), 'lin')
      await app.matches.findCount('2 matches with a player matching “lin”')
      app.back()
      expect(await app.dashboard.findHeading()).toBeInTheDocument()
    })

    it('shows the previous search’s results on Back', async () => {
      serveWorld()
      const app = await AppPage.render('/matches?q=lin', '/matches?q=rosa')
      await app.matches.findCount('1 match with a player matching “rosa”')
      app.back()
      expect(
        await app.matches.findCount('2 matches with a player matching “lin”'),
      ).toBeInTheDocument()
    })

    it('shows every match again from the field’s clear button', async ({ user }) => {
      serveWorld()
      const page = await renderMatches('/matches?q=lin')
      await user.click(await page.findFieldClear())
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    describe('while a new search loads', () => {
      it('says what it is searching for', async ({ user }) => {
        holdSearch('ros')
        const page = await renderMatches('/matches?q=ro')
        await page.findCount('2 matches with a player matching “ro”')
        await user.type(page.searchField, 's')
        expect(await page.findCount('Searching for “ros”…')).toBeInTheDocument()
      })

      it('keeps the last search’s results', async ({ user }) => {
        holdSearch('ros')
        const page = await renderMatches('/matches?q=ro')
        await page.findCount('2 matches with a player matching “ro”')
        await user.type(page.searchField, 's')
        await page.findCount('Searching for “ros”…')
        expect(page.queryMatch(' brave-heron-91tq')).toBeInTheDocument()
      })

      it('marks the list busy', async ({ user }) => {
        holdSearch('ros')
        const page = await renderMatches('/matches?q=ro')
        await page.findCount('2 matches with a player matching “ro”')
        await user.type(page.searchField, 's')
        expect(await page.findList({ busy: true })).toBeInTheDocument()
      })

      it('shows the new results once they are in', async ({ user }) => {
        const release = holdSearch('ros')
        const page = await renderMatches('/matches?q=ro')
        await page.findCount('2 matches with a player matching “ro”')
        await user.type(page.searchField, 's')
        await page.findCount('Searching for “ros”…')
        release()
        expect(
          await page.findCount('1 match with a player matching “ros”'),
        ).toBeInTheDocument()
      })
    })

    describe('no results', () => {
      it('says no match has a player matching the search', async () => {
        const page = await renderMatches('/matches?q=zzq')
        expect(
          await page.findCount('No matches with a player matching “zzq”'),
        ).toBeInTheDocument()
      })

      it('says how to search', async () => {
        const page = await renderMatches('/matches?q=zzq')
        expect(
          await page.findText('Search by part of a username, like “otter”.'),
        ).toBeInTheDocument()
      })

      it('keeps the state filter', async () => {
        const page = await renderMatches('/matches?q=zzq')
        expect(await page.findChip('All')).toBeInTheDocument()
      })

      it('shows every match again on Clear search', async ({ user }) => {
        const page = await renderMatches('/matches?q=zzq')
        await user.click(await page.findNoResultsClear())
        expect(await page.findCount('41 matches')).toBeInTheDocument()
      })

      it('returns focus to the field on Clear search', async ({ user }) => {
        const page = await renderMatches('/matches?q=zzq')
        await user.click(await page.findNoResultsClear())
        await page.findCount('41 matches')
        expect(page.searchField).toHaveFocus()
      })
    })

    describe('offline', () => {
      it('is disabled', async () => {
        const page = await renderMatches()
        await page.findMatch(firstOf41)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toBeDisabled()
      })

      it('says search and filters need a connection', async () => {
        const page = await renderMatches()
        await page.findMatch(firstOf41)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toHaveAccessibleDescription(
          'Search and filters need a connection.',
        )
      })

      it('disables the chips too', async () => {
        const page = await renderMatches()
        await page.findMatch(firstOf41)
        act(() => onlineManager.setOnline(false))
        expect(await page.findChip('Official')).toBeDisabled()
      })
    })
  })

  describe('end of the list', () => {
    it('marks the end with the total', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findText('End of list · 10 matches')).toBeInTheDocument()
    })
  })

  describe('empty', () => {
    it('says there are no matches yet', async () => {
      server.use(matches.empty())
      const page = await renderMatches()
      expect(await page.findCount('No matches yet')).toBeInTheDocument()
    })

    it('says how matches are logged', async () => {
      server.use(matches.empty())
      const page = await renderMatches()
      expect(
        await page.findText(
          'Log one after you play. It saves on this phone first, so it works without a connection.',
        ),
      ).toBeInTheDocument()
    })

    it('starts a match from Start a match', async ({ user }) => {
      server.use(matches.empty())
      const app = await AppPage.render('/matches')
      await user.click(await app.matches.findStartMatch())
      expect(await app.newMatch.findHeading()).toBeInTheDocument()
    })

    it('hides the state filter', async () => {
      server.use(matches.empty())
      const page = await renderMatches()
      await page.findCount('No matches yet')
      expect(page.queryChips()).not.toBeInTheDocument()
    })
  })

  describe('first load failed', () => {
    it('says the matches couldn’t load', async () => {
      server.use(matches.serverError())
      const page = await renderMatches()
      expect(await page.findAlert('Couldn’t load matches')).toBeInTheDocument()
    })

    it('loads them on Retry', async ({ user }) => {
      server.use(matches.serverError())
      const page = await renderMatches()
      const retry = await page.findRetry()
      server.use(matches.ok())
      await user.click(retry)
      expect(await page.findMatch(firstOf41)).toBeInTheDocument()
    })

    it('blames the server for a malformed response', async () => {
      server.use(matches.ok({ all: [{ ...world[0], bestOf: 4 }] }))
      const page = await renderMatches()
      expect(await page.findAlert('Couldn’t load matches')).toBeInTheDocument()
    })

    it('blames the server for a signature awaited from someone not playing', async () => {
      server.use(
        matches.document({
          data: [
            {
              ...matchResource(world[1]),
              attributes: {
                ...matchResource(world[1]).attributes,
                status: { kind: 'awaitingSignature', from: [lin.id] },
              },
            },
          ],
          meta: { total: 1 },
          links: { self: '/api/v1/matches', next: null },
        }),
      )
      const page = await renderMatches()
      expect(await page.findAlert('Couldn’t load matches')).toBeInTheDocument()
    })
  })

  describe('next page failed', () => {
    it('says more matches couldn’t load', async ({ user }) => {
      server.use(matches.nextPageError())
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      expect(await page.findAlert('Couldn’t load more matches')).toBeInTheDocument()
    })

    it('keeps the rows already loaded', async ({ user }) => {
      server.use(matches.nextPageError())
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      await page.findAlert('Couldn’t load more matches')
      expect(page.queryMatch(firstOf41)).toBeInTheDocument()
    })

    it('loads the next page on Retry', async ({ user }) => {
      server.use(matches.nextPageError())
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      const retry = await page.findRetry()
      server.use(matches.ok())
      await user.click(retry)
      expect(await page.findText('End of list · 41 matches')).toBeInTheDocument()
    })
  })

  describe('offline', () => {
    it('says the device is offline', async () => {
      act(() => onlineManager.setOnline(false))
      const page = await renderMatches()
      expect(await page.findAlert('You’re offline')).toBeInTheDocument()
    })

    it('says so when a request gets no response', async () => {
      server.use(matches.networkError())
      const page = await renderMatches()
      expect(await page.findAlert('You’re offline')).toBeInTheDocument()
    })

    it('loads the matches on Try again once a request gets through', async ({ user }) => {
      server.use(matches.networkError())
      const page = await renderMatches()
      const tryAgain = await page.findTryAgain()
      server.use(matches.ok())
      await user.click(tryAgain)
      expect(await page.findMatch(firstOf41)).toBeInTheDocument()
    })

    it('keeps the matches already loaded when the device goes offline', async () => {
      const page = await renderMatches()
      await page.findMatch(firstOf41)
      act(() => onlineManager.setOnline(false))
      expect(await page.findMatch(firstOf41)).toBeInTheDocument()
    })

    it('shows the matches once the device is back online', async () => {
      act(() => onlineManager.setOnline(false))
      const page = await renderMatches()
      await page.findTryAgain()
      act(() => onlineManager.setOnline(true))
      expect(await page.findMatch(firstOf41)).toBeInTheDocument()
    })
  })
})
