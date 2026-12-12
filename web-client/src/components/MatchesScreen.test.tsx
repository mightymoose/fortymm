/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { focusManager, onlineManager } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { mockAllIsIntersecting } from 'react-intersection-observer/test-utils'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, vi } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { type LocalMatchRow, saveLocalMatch } from '../device/local-matches.ts'
import { whoami } from '../device/whoami.ts'
import { allMatches, fakeMatch, fakePlayer, matches, matchResource } from '../mocks/matches.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'

// jsdom has no IndexedDB or Web Locks, so the device's identity is stood in for here: by default
// it has none, as in a browser with no WebCrypto; a test that needs one says so (asMe). The
// matches saved on this phone are kept in a fresh in-memory IndexedDB (fake-indexeddb) per test,
// written under a Web Locks stand-in that grants every request at once.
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
  vi.stubGlobal('indexedDB', new IDBFactory())
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, granted: () => Promise<unknown>) => granted() },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  focusManager.setFocused(undefined)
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
  (side) => `${side.players.map((p) => p.username).join(' and ')} Games won: ${side.gamesWon ?? 0}`,
)
const firstOf41 = ` ${newestA} versus ${newestB}`

// Players the server hasn't seen, with their generated usernames from the core's golden vectors
// (core/vectors), which the Rust and Python builds check too.
type UsernameVector = { player_id: string; suffix_length: number; username: string }
const [wren, finch] = (
  JSON.parse(readFileSync('node_modules/fortymm-core-wasm/vectors.json', 'utf8')) as {
    usernames: UsernameVector[]
  }
).usernames
  .filter((vector) => vector.suffix_length === 4)
  .map((vector) => ({ id: vector.player_id, username: vector.username }))
// The first word of wren's username.
const wrenWord = wren.username.split('-')[0]

// A player the server hasn't seen, as this phone keeps it: by id alone.
function unseen({ id }: { id: string }) {
  return { id }
}

// A player whose username the server has confirmed, as this phone keeps it.
function confirmed({ id, username }: { id: string; username: string }) {
  return { id, username }
}

const twelveMinutesAgo = '2026-11-28T14:48:00Z'
// Older than every one of the default 41 matches.
const longAgo = '2020-01-01T00:00:00Z'

// A match saved on this phone: best of 3, unrated, 2–1.
function phoneMatch({
  id = fakeMatch().id,
  sides,
  playedAt,
}: {
  id?: string
  sides: [{ id: string; username?: string }[], { id: string; username?: string }[]]
  playedAt: string
}): LocalMatchRow {
  return {
    id,
    playedAt,
    bestOf: 3,
    rated: false,
    sides: [
      { players: sides[0], gamesWon: 2 },
      { players: sides[1], gamesWon: 1 },
    ],
    savedAt: playedAt,
  }
}

async function savePhone(...rows: LocalMatchRow[]) {
  for (const row of rows) await saveLocalMatch(row)
}

// The server's row for the match with `id`, once it has it: lin.chen's 2–1 over rosa.m, official.
function serverOf(id: string) {
  return fakeMatch({
    id,
    sides: [[lin], [rosa]],
    status: 'official',
    games: [2, 1],
    bestOf: 3,
    rated: false,
    playedAt: twelveMinutesAgo,
  })
}

describe('MatchesScreen', () => {
  it('shows its heading', async () => {
    const page = await renderMatches()
    expect(await page.findHeading()).toBeInTheDocument()
  })

  it('links to a new match from beside its heading', async () => {
    const page = await renderMatches()
    expect(await page.findNewMatch()).toHaveAttribute('href', '/matches/new')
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
    it('says a match is live while its scores are entered, how long it is, and when it was played', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' tomas_r Games')).toHaveAccessibleName(
        'Live Best of 3 · Unrated · 35 minutes ago meera_p Games won: 1 versus tomas_r Games won: 0',
      )
    })

    it('says “Unnamed opponent” for a second side with no players', async () => {
      server.use(
        matches.ok({
          all: [fakeMatch({ sides: [[tomas], []], status: 'scoring', games: [null, null] })],
        }),
      )
      const page = await renderMatches()
      expect(await page.findMatch(' tomas_r Games')).toHaveAccessibleName(
        /tomas_r Games won: 0 versus Unnamed opponent Games won: 0$/,
      )
    })

    it('says “Unnamed opponent” for a first side with no players', async () => {
      server.use(
        matches.ok({
          all: [fakeMatch({ sides: [[], [tomas]], status: 'scoring', games: [null, null] })],
        }),
      )
      const page = await renderMatches()
      expect(await page.findMatch(' tomas_r Games')).toHaveAccessibleName(
        /Unnamed opponent Games won: 0 versus tomas_r Games won: 0$/,
      )
    })

    it('finds a match with a side with no players by its other player', async () => {
      server.use(
        matches.ok({
          all: [
            fakeMatch({ sides: [[tomas], []], status: 'scoring' }),
            fakeMatch({ sides: [[lin], []], status: 'scoring' }),
          ],
        }),
      )
      const page = await renderMatches('/matches?q=tomas')
      expect(await page.findMatch(' tomas_r Games')).toHaveAccessibleName(/Unnamed opponent/)
    })

    it('says a match needs your signature when it waits on this device’s player', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' dkowalski Games won: 2')).toHaveAccessibleName(
        /^Needs your signature Best of 5 · Rated · 2 hours ago /,
      )
    })

    it('says a singles match waits for your opponent’s signature', async () => {
      asMe()
      server.use(
        matches.ok({
          all: [fakeMatch({ sides: [[me], [tomas]], status: 'awaitingSignature', from: [tomas] })],
        }),
      )
      const page = await renderMatches()
      expect(await page.findMatch(' tomas_r Games')).toHaveAccessibleName(
        /^Waiting for your opponent to sign /,
      )
    })

    it('says a doubles match waits for the other team’s signature', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch('tomas_r and jbaptiste')).toHaveAccessibleName(
        /^Waiting for the other team to sign /,
      )
    })

    it('says a match waits for a signature when this device’s player isn’t in it', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' dkowalski Games won: 2')).toHaveAccessibleName(
        /^Waiting for a signature /,
      )
    })

    it('says a pair’s players one after the other', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch('tomas_r and jbaptiste')).toHaveAccessibleName(
        'Waiting for a signature Best of 5 · Rated · Nov 24 meera_p and lin.chen Games won: 3 versus tomas_r and jbaptiste Games won: 0',
      )
    })

    it('gives the time of a match played yesterday', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' lin.chen Games won: 3 versus meera_p')).toHaveAccessibleName(
        /^Official Best of 5 · Rated · yesterday at 7:40\sPM /,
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

    it('says an official result was corrected', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' rosa.m ')).toHaveAccessibleName(
        /^Official · corrected .* rosa\.m Games won: 2$/,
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

    it('says a result wasn’t applied', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' quiet-lynx-0p3d ')).toHaveAccessibleName(
        /^Not applied .* quiet-lynx-0p3d Games won: \d$/,
      )
    })

    it('doesn’t make a result that wasn’t applied strong', async () => {
      serveWorld()
      const page = await renderMatches()
      expect((await page.findName(' wes_okafor ', 'wes_okafor')).closest('strong')).toBeNull()
    })

    it('says a match was closed, and shows no games', async () => {
      serveWorld()
      const page = await renderMatches()
      expect(await page.findMatch(' brave-heron-91tq')).toHaveAccessibleName(
        'Closed Best of 5 · Rated · Nov 18 dkowalski versus brave-heron-91tq',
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

  describe('signature flash', () => {
    it('says one match needs your signature', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      expect(await page.findFlash('1 match needs your signature')).toBeInTheDocument()
    })

    it('says how many matches need your signature', async () => {
      asMe()
      const waiting = Array.from({ length: 3 }, () =>
        fakeMatch({ sides: [[me], [dk]], status: 'awaitingSignature', from: [me] }),
      )
      server.use(matches.ok({ all: [...waiting, ...world] }))
      const page = await renderMatches()
      expect(await page.findFlash('4 matches need your signature')).toBeInTheDocument()
    })

    it('goes once no match needs your signature', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      const flash = await page.findFlash('1 match needs your signature')
      server.use(matches.ok({ all: world.filter((m) => m.status.kind !== 'awaitingSignature') }))
      act(() => focusManager.setFocused(true))
      await page.findFlashGone()
      expect(flash).not.toBeInTheDocument()
    })

    it('is not there without the device’s identity', async () => {
      serveWorld()
      const page = await renderMatches()
      await page.findCount('10 matches')
      expect(page.queryFlash()).not.toBeInTheDocument()
    })

    it('goes offline, since only the server can filter by it', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      await page.findFlash('1 match needs your signature')
      act(() => onlineManager.setOnline(false))
      expect(page.queryFlash()).not.toBeInTheDocument()
    })

    it('shows only the matches needing your signature on Review', async ({ user }) => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findFlashAction('Review'))
      expect(await page.findCount('1 match')).toBeInTheDocument()
    })

    it('puts the filter in the address on Review', async ({ user }) => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/matches')
      await user.click(await app.matches.findFlashAction('Review'))
      await app.matches.findCount('1 match')
      expect(app.path).toBe('/matches?state=needs-my-signature')
    })

    it('says it is loading while those matches load', async ({ user }) => {
      asMe()
      server.use(matches.ok({ all: world, latency: 100 }))
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findFlashAction('Review'))
      expect(await page.findCount('Loading matches…')).toBeInTheDocument()
    })

    it('keeps the last rows while those matches load', async ({ user }) => {
      asMe()
      server.use(matches.ok({ all: world, latency: 100 }))
      const page = await renderMatches()
      await page.findCount('10 matches')
      await user.click(await page.findFlashAction('Review'))
      await page.findCount('Loading matches…')
      expect(page.queryMatch(' tomas_r Games')).toBeInTheDocument()
    })

    it('goes while it filters the list', async ({ user }) => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      await user.click(await page.findFlashAction('Review'))
      await page.findCount('1 match')
      expect(page.queryFlash()).not.toBeInTheDocument()
    })

    it('titles the list Matches to sign once it filters it', async ({ user }) => {
      asMe()
      serveWorld()
      const page = await renderMatches()
      await user.click(await page.findFlashAction('Review'))
      expect(await page.findTitle('Matches to sign')).toBeInTheDocument()
    })

    it('shows every match again from All matches', async ({ user }) => {
      asMe()
      serveWorld()
      const page = await renderMatches('/matches?state=needs-my-signature')
      await page.findCount('1 match')
      await user.click(await page.findAllMatches())
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    it('drops the search on All matches', async ({ user }) => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/matches?q=lin&state=needs-my-signature')
      await user.click(await app.matches.findAllMatches())
      await app.matches.findTitle('Matches')
      expect(app.path).toBe('/matches')
    })

    it('drops the search on Review', async ({ user }) => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/matches?q=lin')
      await user.click(await app.matches.findFlashAction('Review'))
      await app.matches.findTitle('Matches to sign')
      expect(app.path).toBe('/matches?state=needs-my-signature')
    })

    it('shows every match again on Back after Review', async ({ user }) => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/matches')
      await user.click(await app.matches.findFlashAction('Review'))
      await app.matches.findCount('1 match')
      app.back()
      expect(await app.matches.findCount('10 matches')).toBeInTheDocument()
    })
  })

  describe('needs my signature filter', () => {
    it('shows only the matches waiting on this device’s player', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches('/matches?state=needs-my-signature')
      expect(await page.findCount('1 match')).toBeInTheDocument()
    })

    it('goes back to every match on Back', async () => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/matches', '/matches?state=needs-my-signature')
      await app.matches.findCount('1 match')
      app.back()
      expect(await app.matches.findCount('10 matches')).toBeInTheDocument()
    })

    it('starts loading the matches to sign before going there', async () => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/settings')
      const requests = AppPage.watchRequests()
      await app.preloadMatchesToSign()
      expect(
        await requests.find('/api/v1/matches', { 'filter[awaitingSignatureFrom]': me.id }),
      ).toBeDefined()
    })

    it('is ignored without the device’s identity', async () => {
      serveWorld()
      const page = await renderMatches('/matches?state=needs-my-signature')
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    it('filters with the search together', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches('/matches?q=dk&state=needs-my-signature')
      expect(await page.findCount('1 match with a player matching “dk”')).toBeInTheDocument()
    })

    it('keeps the search and the filter on the next page', async ({ user }) => {
      asMe()
      const otters = Array.from({ length: 30 }, (_, i) =>
        fakeMatch({
          sides: [[fakePlayer(`otter_${i}`)], [me]],
          status: 'awaitingSignature',
          from: [me],
        }),
      )
      server.use(matches.ok({ all: [...otters, ...world] }))
      const page = await renderMatches('/matches?q=otter&state=needs-my-signature')
      await user.click(await page.findLoadMore())
      expect(await page.findText('End of list · 30 matches')).toBeInTheDocument()
    })

    it('says no matches waiting for your signature have a player matching the search', async () => {
      asMe()
      serveWorld()
      const page = await renderMatches('/matches?q=lynx&state=needs-my-signature')
      expect(
        await page.findCount('No matches waiting for your signature with a player matching “lynx”'),
      ).toBeInTheDocument()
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
      expect(await page.findMatch('tomas_r and jbaptiste')).toBeInTheDocument()
    })

    it('marks the part of each username that matched', async () => {
      serveWorld()
      const page = await renderMatches('/matches?q=li')
      expect(await page.findMarked('tomas_r and jbaptiste')).toHaveTextContent(/^li$/)
    })

    it('fills the field from the address', async () => {
      const page = await renderMatches('/matches?q=lin')
      expect(await page.findSearchField()).toHaveValue('lin')
    })

    it('puts the search in the address as you type, beside the filter', async ({ user }) => {
      asMe()
      serveWorld()
      const app = await AppPage.render('/matches?state=needs-my-signature')
      await user.type(await app.matches.findSearchField(), 'dk')
      await app.matches.findCount('1 match with a player matching “dk”')
      expect(app.path).toBe('/matches?state=needs-my-signature&q=dk')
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
      it('stays enabled, for the matches on this phone', async () => {
        const page = await renderMatches()
        await page.findMatch(firstOf41)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toBeEnabled()
      })

      it('says it searches only the matches on this phone', async () => {
        const page = await renderMatches()
        await page.findMatch(firstOf41)
        act(() => onlineManager.setOnline(false))
        expect(page.searchField).toHaveAccessibleDescription(
          'Offline: searching matches on this phone only.',
        )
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
          meta: { page: { total: 1 } },
          links: { self: '/api/v1/matches', next: null },
        }),
      )
      const page = await renderMatches()
      expect(await page.findAlert('Couldn’t load matches')).toBeInTheDocument()
    })
  })

  describe('preload failed', () => {
    it('loads the matches on arriving', async ({ user }) => {
      server.use(matches.serverError())
      const app = await AppPage.render('/settings')
      const link = await app.layout.findSidebarLink('Matches')
      const answered = new Promise((settle) => server.events.on('response:mocked', settle))
      await user.hover(link)
      await act(() => answered)
      server.use(matches.ok())
      await user.click(link)
      expect(await app.matches.findMatch(firstOf41)).toBeInTheDocument()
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

    it('says the rest will load once back online, at the end of the list', async () => {
      const page = await renderMatches()
      await page.findMatch(firstOf41)
      act(() => onlineManager.setOnline(false))
      expect(
        await page.findText('You’re offline. More matches will load when you’re back online.'),
      ).toBeInTheDocument()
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

  describe('on this phone', () => {
    it('says a match saved on this phone isn’t sent yet, its unseen player by their username', async () => {
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches()
      expect(await page.findMatch(' lin.chen Games won: 2')).toHaveAccessibleName(
        `On this phone · not sent yet Best of 3 · Unrated · 12 minutes ago lin.chen Games won: 2 versus ${wren.username} Games won: 1`,
      )
    })

    it('doesn’t make its leader strong, since it isn’t official', async () => {
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches()
      expect((await page.findName(' lin.chen Games won: 2', 'lin.chen')).closest('strong')).toBeNull()
    })

    it('gives every player their generated username without the device’s identity', async () => {
      await savePhone(phoneMatch({ sides: [[unseen(wren)], [unseen(finch)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches()
      expect(await page.findMatch(wren.username)).toHaveAccessibleName(
        `On this phone · not sent yet Best of 3 · Unrated · 12 minutes ago ${wren.username} Games won: 2 versus ${finch.username} Games won: 1`,
      )
    })

    it('sorts among the server’s matches by when it was played', async () => {
      serveWorld()
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: '2026-11-28T10:00:00Z' }))
      const page = await renderMatches()
      const phoneRow = await page.findMatch(wren.username)
      expect((await page.findMatch(' dkowalski Games won: 2')).closest('li')?.nextElementSibling).toContainElement(phoneRow)
    })

    it('counts the matches not sent yet', async () => {
      serveWorld()
      await savePhone(
        phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }),
        phoneMatch({ sides: [[confirmed(rosa)], [unseen(finch)]], playedAt: '2026-11-20T10:00:00Z' }),
      )
      const page = await renderMatches()
      expect(await page.findCount('12 matches · 2 not sent yet')).toBeInTheDocument()
    })

    it('waits for the page it falls in, so a next page doesn’t move it', async () => {
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: longAgo }))
      const page = await renderMatches()
      await page.findText('25 of 42 shown')
      expect(page.queryMatch(wren.username)).not.toBeInTheDocument()
    })

    it('shows once the page it falls in has loaded', async ({ user }) => {
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: longAgo }))
      const page = await renderMatches()
      await user.click(await page.findLoadMore())
      expect(await page.findMatch(wren.username)).toBeInTheDocument()
    })

    it('gives way to the server’s row for the same match', async () => {
      server.use(matches.ok({ all: [serverOf(world[0].id), ...world.slice(1)] }))
      await savePhone(
        phoneMatch({ id: world[0].id, sides: [[confirmed(lin)], [confirmed(rosa)]], playedAt: twelveMinutesAgo }),
      )
      const page = await renderMatches()
      expect(await page.findCount('10 matches')).toBeInTheDocument()
    })

    it('keeps focus when the server’s row for it arrives', async () => {
      const id = fakeMatch().id
      serveWorld()
      await savePhone(
        phoneMatch({ id, sides: [[confirmed(lin)], [confirmed(rosa)]], playedAt: twelveMinutesAgo }),
      )
      const page = await renderMatches()
      const phoneRow = await page.findMatch('On this phone · not sent yet')
      act(() => phoneRow.focus())
      server.use(matches.ok({ all: [serverOf(id), ...world] }))
      act(() => focusManager.setFocused(true))
      expect(await page.findMatch('Official Best of 3 · Unrated · 12 minutes ago')).toHaveFocus()
    })

    it('shows once it is saved', async () => {
      serveWorld()
      const page = await renderMatches()
      await page.findCount('10 matches')
      await act(() =>
        saveLocalMatch(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo })),
      )
      expect(await page.findMatch(wren.username)).toBeInTheDocument()
    })

    it('is found by the search, by any player', async () => {
      serveWorld()
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches(`/matches?q=${wrenWord.toUpperCase()}`)
      expect(await page.findMatch(wren.username)).toBeInTheDocument()
    })

    it('is left out by the search when no player matches', async () => {
      serveWorld()
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches('/matches?q=rosa')
      await page.findCount('1 match with a player matching “rosa”')
      expect(page.queryMatch(wren.username)).not.toBeInTheDocument()
    })

    it('marks the part of a generated username the search matched', async () => {
      serveWorld()
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches(`/matches?q=${wrenWord}`)
      expect(await page.findMarked(wren.username)).toHaveTextContent(wrenWord)
    })

    it('is left out of the matches needing your signature, since it waits on no one', async () => {
      asMe()
      serveWorld()
      await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
      const page = await renderMatches('/matches?state=needs-my-signature')
      await page.findCount('1 match')
      expect(page.queryMatch(wren.username)).not.toBeInTheDocument()
    })

    describe('with no matches on the server', () => {
      it('shows the matches on this phone rather than none', async () => {
        server.use(matches.empty())
        await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
        const page = await renderMatches()
        expect(await page.findMatch(wren.username)).toBeInTheDocument()
      })

      it('counts them', async () => {
        server.use(matches.empty())
        await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
        const page = await renderMatches()
        expect(await page.findCount('1 match · 1 not sent yet')).toBeInTheDocument()
      })
    })

    describe('when the first page failed', () => {
      it('says the server’s matches couldn’t load', async () => {
        server.use(matches.serverError())
        await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
        const page = await renderMatches()
        expect(await page.findAlert('Couldn’t load matches from the server')).toBeInTheDocument()
      })

      it('shows the matches on this phone below', async () => {
        server.use(matches.serverError())
        await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
        const page = await renderMatches()
        expect(await page.findListNamed('On this phone')).toContainElement(
          await page.findMatch(wren.username),
        )
      })

      it('counts the matches on this phone', async () => {
        server.use(matches.serverError())
        await savePhone(phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }))
        const page = await renderMatches()
        expect(await page.findCount('1 match on this phone')).toBeInTheDocument()
      })
    })

    describe('offline', () => {
      async function renderOffline(path?: string) {
        await savePhone(
          phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }),
          phoneMatch({ sides: [[confirmed(rosa)], [unseen(finch)]], playedAt: '2026-11-27T20:05:00Z' }),
        )
        act(() => onlineManager.setOnline(false))
        return renderMatches(path)
      }

      it('says only the matches on this phone are shown', async () => {
        const page = await renderOffline()
        expect(
          await page.findText(
            'You’re offline. These are the matches saved on this phone. The rest will load when you’re back online.',
          ),
        ).toBeInTheDocument()
      })

      it('shows the matches on this phone', async () => {
        const page = await renderOffline()
        expect(await page.findListNamed('Matches on this phone')).toContainElement(
          await page.findMatch(finch.username),
        )
      })

      it('counts them', async () => {
        const page = await renderOffline()
        expect(await page.findCount('2 matches on this phone')).toBeInTheDocument()
      })

      it('searches them', async ({ user }) => {
        const page = await renderOffline()
        await user.type(await page.findSearchField(), 'ROSA')
        expect(
          await page.findCount('1 match on this phone with a player matching “ROSA”'),
        ).toBeInTheDocument()
      })

      it('says when the search keeps none of them', async () => {
        const page = await renderOffline('/matches?q=zzq')
        expect(
          await page.findCount('No matches on this phone with a player matching “zzq”'),
        ).toBeInTheDocument()
      })

      it('marks the end of them', async () => {
        const page = await renderOffline()
        expect(await page.findText('End of matches on this phone')).toBeInTheDocument()
      })

      it('waits for the device to be back online rather than offering Try again', async () => {
        const page = await renderOffline()
        await page.findText('End of matches on this phone')
        expect(page.queryTryAgain()).not.toBeInTheDocument()
      })

      it('offers Try again when a request got no response', async () => {
        server.use(matches.networkError())
        await savePhone(
          phoneMatch({ sides: [[confirmed(lin)], [unseen(wren)]], playedAt: twelveMinutesAgo }),
        )
        const page = await renderMatches()
        expect(await page.findTryAgain()).toBeInTheDocument()
      })

      it('shows the server’s matches once the device is back online', async () => {
        const page = await renderOffline()
        await page.findCount('2 matches on this phone')
        act(() => onlineManager.setOnline(true))
        expect(await page.findCount('43 matches · 2 not sent yet')).toBeInTheDocument()
      })
    })
  })
})
