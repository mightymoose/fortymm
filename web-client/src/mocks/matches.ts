import { base, en, Faker } from '@faker-js/faker'
import { delay, http, HttpResponse, type JsonBodyType } from 'msw'
import { findIgnoringCase } from '../lib/find-ignoring-case.ts'
import {
  getMatchesUrl,
  type Match,
  type MatchesDocument,
  type MatchesState,
  matchesPageSize,
  newestFirst,
  type MatchResource,
  type MatchStatus,
  type Player,
} from '../components/matches-query.ts'
import { jsonApiMediaType } from '../components/players-query.ts'
import { allPlayers } from './players.ts'

// MSW handlers for GET /api/v1/matches, answering with JSON:API documents. `ok` is the default
// (see handlers.ts) and the dev server's (see dev-handlers.ts); a test swaps in another with
// `server.use(matches.serverError())`, or serves its own matches with `matches.ok({ all: [...] })`.

// Seeded, so the same matches every run. Their players are the players list's
// (src/mocks/players.ts).
const faker = new Faker({ locale: [en, base] })
faker.seed(41)

const players: Player[] = allPlayers.map(({ id, username }) => ({ id, username }))
// The players list's longest usernames.
const longPlayers = [...players].sort((a, b) => b.username.length - a.username.length).slice(0, 3)

const minute = 60_000

// The kinds of result a fake match can have: a status, or an official result that was corrected.
type FakeStatus =
  | Exclude<MatchStatus['kind'], 'notApplied' | 'onThisPhone'>
  | 'corrected'
  | 'notApplied:closed'
  | 'notApplied:superseded'
  | 'notApplied:notAllowed'

// A match between `sides`' players, `minutesAgo` before now, with `status`'s kind of result.
// Its games fit its status: a winner with enough games once it counts, fewer while being scored,
// none when closed. `games` and, waiting for signatures, `from` say exactly.
export function fakeMatch({
  sides = singles(),
  status = 'official',
  games: givenGames,
  from,
  minutesAgo = faker.number.int({ min: 1, max: 60 * 24 * 300 }),
  bestOf = faker.helpers.arrayElement([3, 5, 5, 5, 7]),
  ...overrides
}: {
  sides?: [Player[], Player[]]
  status?: FakeStatus
  games?: [number | null, number | null]
  from?: Player[]
  minutesAgo?: number
  bestOf?: number
} & Partial<Pick<Match, 'id' | 'rated' | 'playedAt'>> = {}): Match {
  const needed = (bestOf + 1) / 2
  const won = () => faker.number.int({ min: 0, max: needed - 1 })
  const winnerFirst = faker.datatype.boolean()
  const result = (): [number, number] => (winnerFirst ? [needed, won()] : [won(), needed])
  const games: [number | null, number | null] =
    givenGames ??
    (status === 'closed' ? [null, null] : status === 'scoring' ? [won(), won()] : result())
  return {
    id: faker.string.hexadecimal({ length: 64, casing: 'lower', prefix: '' }),
    playedAt: new Date(Date.now() - minutesAgo * minute).toISOString(),
    bestOf,
    rated: faker.datatype.boolean({ probability: 0.7 }),
    sides: [
      { players: sides[0], gamesWon: games[0] },
      { players: sides[1], gamesWon: games[1] },
    ],
    status: statusOf(status, from ?? [faker.helpers.arrayElement(sides[1])], games),
    ...overrides,
  }
}

function statusOf(
  status: FakeStatus,
  from: Player[],
  games: [number | null, number | null],
): MatchStatus {
  switch (status) {
    case 'awaitingSignature':
      return { kind: 'awaitingSignature', from }
    case 'corrected':
      return { kind: 'official', replaced: [games[1] ?? 0, games[0] ?? 0] }
    case 'official':
      return { kind: 'official', replaced: null }
    case 'notApplied:closed':
      return { kind: 'notApplied', reason: 'closed' }
    case 'notApplied:superseded':
      return { kind: 'notApplied', reason: 'superseded' }
    case 'notApplied:notAllowed':
      return { kind: 'notApplied', reason: 'notAllowed' }
    case 'scoring':
      return { kind: 'scoring' }
    case 'closed':
      return { kind: 'closed' }
  }
}

// A player of the players list's world, or, given a username, a new one.
export function fakePlayer(username?: string): Player {
  if (username === undefined) return faker.helpers.arrayElement(players)
  return { id: faker.string.hexadecimal({ length: 64, casing: 'lower', prefix: '' }), username }
}

// Two players, one a side.
function singles(): [Player[], Player[]] {
  const taken: Player[] = []
  return [sideOf(1, taken), sideOf(1, taken)]
}

// One side: a player, or, for doubles, a pair; distinct from everyone already playing.
function sideOf(size: number, taken: Player[]) {
  const side = faker.helpers.arrayElements(
    players.filter((p) => !taken.includes(p)),
    size,
  )
  taken.push(...side)
  return side
}

// The newest matches show every status in turn; older ones are mostly official.
const recentStatuses = [
  'scoring',
  'awaitingSignature',
  'official',
  'awaitingSignature',
  'corrected',
  'notApplied:closed',
  'closed',
  'official',
  'awaitingSignature',
  'notApplied:superseded',
  'official',
  'notApplied:notAllowed',
] as const

// How long ago each was played, newest first: 35 minutes, 2 hours, yesterday evening, then
// further back, over a year in all.
function minutesAgoOf(index: number) {
  const recent = [35, 2 * 60, 20 * 60]
  if (index < recent.length) return recent[index]
  return Math.round(index ** 2 * 0.27 * 24 * 60 + faker.number.int({ min: 0, max: 600 }))
}

// 41 matches: every status, singles and every fourth one doubles, two pairs with the longest
// usernames (one waiting for a signature, one official).
export const allMatches: Match[] = Array.from({ length: 41 }, (_, index) => {
  const size = index % 4 === 3 ? 2 : 1
  const isLong = index === 3 || index === 10
  const taken: Player[] = isLong ? [...longPlayers] : []
  const sides: [Player[], Player[]] = isLong
    ? [[longPlayers[0], sideOf(1, taken)[0]], [longPlayers[1], longPlayers[2]]]
    : [sideOf(size, taken), sideOf(size, taken)]
  return fakeMatch({
    sides,
    minutesAgo: minutesAgoOf(index),
    status:
      recentStatuses[index] ??
      faker.helpers.weightedArrayElement([
        { weight: 8, value: 'official' as const },
        { weight: 1, value: 'corrected' as const },
        { weight: 1, value: 'closed' as const },
      ]),
  })
}).sort(newestFirst)

// `matches` with `me` playing, first on the first side: in every fifth one from the second, where
// a match waiting for a signature waits for theirs; and in the newest doubles and singles matches
// otherwise waiting for one, which then wait for the other side's.
export function withPlayer(matches: Match[], me: Player): Match[] {
  const waiting = matches.flatMap((match, index) =>
    match.status.kind === 'awaitingSignature' && index % 5 !== 1 ? [index] : [],
  )
  const onOtherSide = new Set([
    waiting.find((index) => matches[index].sides[0].players.length > 1),
    waiting.find((index) => matches[index].sides[0].players.length === 1),
  ])
  return matches.map((match, index) => {
    const isAskedToSign = index % 5 === 1
    if (!isAskedToSign && !onOtherSide.has(index)) return match
    const [first, second] = match.sides
    const sides: Match['sides'] = [{ ...first, players: [me, ...first.players.slice(1)] }, second]
    const status: MatchStatus =
      isAskedToSign && match.status.kind === 'awaitingSignature'
        ? { kind: 'awaitingSignature', from: [me] }
        : match.status
    return { ...match, sides, status }
  })
}

// A match saved on a phone is never the server's, so it has no resource.
export function matchResource({ id, status, ...attributes }: Match): MatchResource {
  if (status.kind === 'onThisPhone') throw new Error('A match on this phone isn’t the server’s')
  return {
    type: 'matches',
    id,
    attributes: {
      ...attributes,
      status:
        status.kind === 'awaitingSignature'
          ? { kind: status.kind, from: status.from.map((p) => p.id) }
          : status,
    },
  }
}

// The search, `filter[player]` trimmed; empty without one.
function searchOf(request: Request) {
  return (new URL(request.url).searchParams.get('filter[player]') ?? '').trim()
}

function stateOf(request: Request): MatchesState {
  const params = new URL(request.url).searchParams
  const from = params.get('filter[awaitingSignatureFrom]')
  return from === null ? 'all' : { awaitingSignatureFrom: from }
}

function keeps(match: Match, search: string, state: MatchesState) {
  const players = match.sides.flatMap((side) => side.players)
  if (search !== '' && !players.some((p) => findIgnoringCase(p.username, search))) return false
  if (state === 'all') return true
  return (
    match.status.kind === 'awaitingSignature' &&
    match.status.from.some((p) => p.id === state.awaitingSignatureFrom)
  )
}

// The matches the filters keep, a page at a time. The cursor is the index of the page's first
// match among them; the client never reads it.
function documentOf(all: Match[], request: Request): MatchesDocument {
  const url = new URL(request.url)
  const search = searchOf(request)
  const state = stateOf(request)
  const found = all.filter((match) => keeps(match, search, state))
  const after = url.searchParams.get('page[after]')
  const size = Number(url.searchParams.get('page[size]') ?? matchesPageSize)
  const start = after === null ? 0 : Number(atob(after))
  const end = start + size
  return {
    data: found.slice(start, end).map(matchResource),
    meta: { page: { total: found.length } },
    links: {
      self: url.pathname + url.search,
      next:
        end < found.length ? getMatchesUrl({ search, state, size, after: btoa(String(end)) }) : null,
    },
  }
}

function jsonApi(document: JsonBodyType) {
  return HttpResponse.json(document, { headers: { 'Content-Type': jsonApiMediaType } })
}

const isFirstPage = (request: Request) => !new URL(request.url).searchParams.has('page[after]')

// The matches to serve, or a way to get them when the request comes (the dev server's depend on
// the device's player, which takes a moment to work out).
type Matches = Match[] | (() => Promise<Match[]>)
const resolve = async (all: Matches) => (typeof all === 'function' ? await all() : all)

export const matches = {
  // `latency` (ms) makes loading visible on the dev server.
  ok: ({ all = allMatches, latency = 0 }: { all?: Matches; latency?: number } = {}) =>
    http.get(getMatchesUrl(), async ({ request }) => {
      if (latency) await delay(latency)
      return jsonApi(documentOf(await resolve(all), request))
    }),
  // A search for `search` gets no answer until `until` settles; every other request is answered
  // as `ok` answers it. For what is on screen while a search loads.
  heldSearch: ({
    all = allMatches,
    search,
    until,
  }: {
    all?: Match[]
    search: string
    until: Promise<unknown>
  }) =>
    http.get(getMatchesUrl(), async ({ request }) => {
      if (searchOf(request) === search) await until
      return jsonApi(documentOf(all, request))
    }),
  empty: () => http.get(getMatchesUrl(), ({ request }) => jsonApi(documentOf([], request))),
  // Any body at all, such as one that doesn't follow the contract.
  document: (document: JsonBodyType) => http.get(getMatchesUrl(), () => jsonApi(document)),
  serverError: () => http.get(getMatchesUrl(), () => new HttpResponse(null, { status: 500 })),
  // The first page loads; every later one fails.
  nextPageError: () =>
    http.get(getMatchesUrl(), ({ request }) =>
      isFirstPage(request)
        ? jsonApi(documentOf(allMatches, request))
        : new HttpResponse(null, { status: 500 }),
    ),
  // No response at all, as when the device is offline: fetch rejects with a TypeError.
  networkError: () => http.get(getMatchesUrl(), () => HttpResponse.error()),
}
