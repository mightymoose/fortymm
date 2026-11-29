import { base, en, Faker } from '@faker-js/faker'
import { delay, http, HttpResponse, type JsonBodyType } from 'msw'
import { findIgnoringCase } from '../lib/find-ignoring-case.ts'
import {
  getUsersUrl,
  jsonApiMediaType,
  usersPageSize,
  type User,
  type UserResource,
  type UsersDocument,
} from '../components/users-query.ts'

// MSW handlers for GET /api/v1/users, answering with JSON:API documents. `ok` is the default (see
// handlers.ts) and the dev server's (see dev-handlers.ts); a test swaps in another with
// `server.use(users.serverError())`, or serves its own users with `users.ok({ all: [...] })`.

// Seeded, so the same 140 users every run.
const faker = new Faker({ locale: [en, base] })
faker.seed(40)

// A player. Guests have generated usernames (agile-meerkat-4b8z); approved accounts chose theirs.
export function fakeUser(overrides: Partial<User> = {}): User {
  const account = overrides.account ?? faker.helpers.arrayElement(['guest', 'approved'] as const)
  const matchCount = overrides.matchCount ?? faker.helpers.weightedArrayElement([
    { weight: 1, value: 0 },
    { weight: 6, value: faker.number.int({ min: 1, max: 300 }) },
  ])
  const days = faker.helpers.arrayElement([1, 7, 90, 600])
  return {
    id: faker.string.hexadecimal({ length: 64, casing: 'lower', prefix: '' }),
    username: account === 'guest' ? guestUsername() : faker.internet.username().toLowerCase(),
    account,
    matchCount,
    lastPlayedAt: matchCount === 0 ? null : faker.date.recent({ days }).toISOString(),
    ...overrides,
  }
}

function guestUsername() {
  const word = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '')
  const adjective = word(faker.word.adjective({ length: { min: 4, max: 7 } }))
  const animal = word(faker.animal.type())
  return `${adjective}-${animal}-${faker.string.alphanumeric({ length: 4, casing: 'lower' })}`
}

// Usernames long enough to wrap, even on a desktop row.
function longUsername() {
  return faker.word.words(6).toLowerCase().replace(/[^a-z ]/g, '').replaceAll(' ', '_')
}

// The server's order: A–Z by username, then id.
function byUsername(a: User, b: User) {
  if (a.username !== b.username) return a.username < b.username ? -1 : 1
  return a.id < b.id ? -1 : 1
}

export const allUsers: User[] = [
  ...Array.from({ length: 136 }, () => fakeUser()),
  ...Array.from({ length: 4 }, () => fakeUser({ account: 'approved', username: longUsername() })),
].sort(byUsername)

export function userResource({ id, ...attributes }: User): UserResource {
  return { type: 'users', id, attributes }
}

// The search, `filter[username]` trimmed; empty without one.
function searchOf(request: Request) {
  return (new URL(request.url).searchParams.get('filter[username]') ?? '').trim()
}

// The users whose username contains the search, ignoring case (every user, with none), a page at
// a time. The cursor is the index of the page's first user among them; the client never reads it.
function documentOf(all: User[], request: Request): UsersDocument {
  const url = new URL(request.url)
  const search = searchOf(request)
  const found = all.filter(
    (user) => search === '' || findIgnoringCase(user.username, search) !== undefined,
  )
  const after = url.searchParams.get('page[after]')
  const size = Number(url.searchParams.get('page[size]') ?? usersPageSize)
  const start = after === null ? 0 : Number(atob(after))
  const end = start + size
  return {
    data: found.slice(start, end).map(userResource),
    meta: { total: found.length },
    links: {
      self: url.pathname + url.search,
      next: end < found.length ? getUsersUrl({ search, size, after: btoa(String(end)) }) : null,
    },
  }
}

function jsonApi(document: JsonBodyType) {
  return HttpResponse.json(document, { headers: { 'Content-Type': jsonApiMediaType } })
}

const isFirstPage = (request: Request) => !new URL(request.url).searchParams.has('page[after]')

export const users = {
  // `latency` (ms) makes loading visible on the dev server.
  ok: ({ all = allUsers, latency = 0 }: { all?: User[]; latency?: number } = {}) =>
    http.get(getUsersUrl(), async ({ request }) => {
      if (latency) await delay(latency)
      return jsonApi(documentOf(all, request))
    }),
  // A search for `search` gets no answer until `until` settles; every other request is answered
  // as `ok` answers it. For what is on screen while a search loads.
  heldSearch: ({
    all = allUsers,
    search,
    until,
  }: {
    all?: User[]
    search: string
    until: Promise<unknown>
  }) =>
    http.get(getUsersUrl(), async ({ request }) => {
      if (searchOf(request) === search) await until
      return jsonApi(documentOf(all, request))
    }),
  empty: () => http.get(getUsersUrl(), ({ request }) => jsonApi(documentOf([], request))),
  // Any body at all, such as one that doesn't follow the contract.
  document: (document: JsonBodyType) => http.get(getUsersUrl(), () => jsonApi(document)),
  serverError: () => http.get(getUsersUrl(), () => new HttpResponse(null, { status: 500 })),
  // The first page loads; every later one fails.
  nextPageError: () =>
    http.get(getUsersUrl(), ({ request }) =>
      isFirstPage(request)
        ? jsonApi(documentOf(allUsers, request))
        : new HttpResponse(null, { status: 500 }),
    ),
  // The first page loads; every later one gets no answer until `until` settles, then loads, or
  // with `fails` fails. For what is on screen while a next page loads, such as a Retry's.
  heldNextPage: ({ until, fails = false }: { until: Promise<unknown>; fails?: boolean }) =>
    http.get(getUsersUrl(), async ({ request }) => {
      if (isFirstPage(request)) return jsonApi(documentOf(allUsers, request))
      await until
      return fails ? new HttpResponse(null, { status: 500 }) : jsonApi(documentOf(allUsers, request))
    }),
  // No response at all, as when the device is offline: fetch rejects with a TypeError.
  networkError: () => http.get(getUsersUrl(), () => HttpResponse.error()),
}
