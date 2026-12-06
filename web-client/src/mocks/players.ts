import { base, en, Faker } from '@faker-js/faker'
import { delay, http, HttpResponse, type JsonBodyType } from 'msw'
import { findIgnoringCase } from '../lib/find-ignoring-case.ts'
import {
  getPlayersUrl,
  jsonApiMediaType,
  playersPageSize,
  type Player,
  type PlayerResource,
  type PlayersDocument,
} from '../components/players-query.ts'

// MSW handlers for GET /api/v1/players, answering with JSON:API documents. `ok` is the default
// (see handlers.ts) and the dev server's (see dev-handlers.ts); a test swaps in another with
// `server.use(players.serverError())`, or serves its own players with
// `players.ok({ all: [...] })`.

// Seeded, so the same 140 players every run.
const faker = new Faker({ locale: [en, base] })
faker.seed(40)

// A player, with a generated username (agile-meerkat-4b8z).
export function fakePlayer(overrides: Partial<Player> = {}): Player {
  const matchCount = overrides.matchCount ?? faker.helpers.weightedArrayElement([
    { weight: 1, value: 0 },
    { weight: 6, value: faker.number.int({ min: 1, max: 300 }) },
  ])
  const days = faker.helpers.arrayElement([1, 7, 90, 600])
  return {
    id: faker.string.hexadecimal({ length: 64, casing: 'lower', prefix: '' }),
    username: generatedUsername(),
    matchCount,
    lastPlayedAt: matchCount === 0 ? null : faker.date.recent({ days }).toISOString(),
    ...overrides,
  }
}

function generatedUsername() {
  const word = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '')
  const adjective = word(faker.word.adjective({ length: { min: 4, max: 7 } }))
  const animal = word(faker.animal.type())
  return `${adjective}-${animal}-${faker.string.alphanumeric({ length: 4, casing: 'lower' })}`
}

// The server's order: A–Z by username, then id.
function byUsername(a: Player, b: Player) {
  if (a.username !== b.username) return a.username < b.username ? -1 : 1
  return a.id < b.id ? -1 : 1
}

export const allPlayers: Player[] = Array.from({ length: 140 }, () => fakePlayer()).sort(byUsername)

export function playerResource({ id, ...attributes }: Player): PlayerResource {
  return { type: 'players', id, attributes }
}

// The search, `filter[username]` trimmed; empty without one.
function searchOf(request: Request) {
  return (new URL(request.url).searchParams.get('filter[username]') ?? '').trim()
}

// The players whose username contains the search, ignoring case (every player, with none), a page
// at a time. The cursor is the index of the page's first player among them; the client never
// reads it.
function documentOf(all: Player[], request: Request): PlayersDocument {
  const url = new URL(request.url)
  const search = searchOf(request)
  const found = all.filter(
    (player) => search === '' || findIgnoringCase(player.username, search) !== undefined,
  )
  const after = url.searchParams.get('page[after]')
  const size = Number(url.searchParams.get('page[size]') ?? playersPageSize)
  const start = after === null ? 0 : Number(atob(after))
  const end = start + size
  return {
    data: found.slice(start, end).map(playerResource),
    meta: { page: { total: found.length } },
    links: {
      self: url.pathname + url.search,
      next: end < found.length ? getPlayersUrl({ search, size, after: btoa(String(end)) }) : null,
    },
  }
}

function jsonApi(document: JsonBodyType) {
  return HttpResponse.json(document, { headers: { 'Content-Type': jsonApiMediaType } })
}

const isFirstPage = (request: Request) => !new URL(request.url).searchParams.has('page[after]')

export const players = {
  // `latency` (ms) makes loading visible on the dev server.
  ok: ({ all = allPlayers, latency = 0 }: { all?: Player[]; latency?: number } = {}) =>
    http.get(getPlayersUrl(), async ({ request }) => {
      if (latency) await delay(latency)
      return jsonApi(documentOf(all, request))
    }),
  // A search for `search` gets no answer until `until` settles; every other request is answered
  // as `ok` answers it. For what is on screen while a search loads.
  heldSearch: ({
    all = allPlayers,
    search,
    until,
  }: {
    all?: Player[]
    search: string
    until: Promise<unknown>
  }) =>
    http.get(getPlayersUrl(), async ({ request }) => {
      if (searchOf(request) === search) await until
      return jsonApi(documentOf(all, request))
    }),
  empty: () => http.get(getPlayersUrl(), ({ request }) => jsonApi(documentOf([], request))),
  // Any body at all, such as one that doesn't follow the contract.
  document: (document: JsonBodyType) => http.get(getPlayersUrl(), () => jsonApi(document)),
  serverError: () => http.get(getPlayersUrl(), () => new HttpResponse(null, { status: 500 })),
  // The first page loads; every later one fails.
  nextPageError: () =>
    http.get(getPlayersUrl(), ({ request }) =>
      isFirstPage(request)
        ? jsonApi(documentOf(allPlayers, request))
        : new HttpResponse(null, { status: 500 }),
    ),
  // The first page loads; every later one gets no answer until `until` settles, then loads, or
  // with `fails` fails. For what is on screen while a next page loads, such as a Retry's.
  heldNextPage: ({ until, fails = false }: { until: Promise<unknown>; fails?: boolean }) =>
    http.get(getPlayersUrl(), async ({ request }) => {
      if (isFirstPage(request)) return jsonApi(documentOf(allPlayers, request))
      await until
      return fails
        ? new HttpResponse(null, { status: 500 })
        : jsonApi(documentOf(allPlayers, request))
    }),
  // No response at all, as when the device is offline: fetch rejects with a TypeError.
  networkError: () => http.get(getPlayersUrl(), () => HttpResponse.error()),
}
