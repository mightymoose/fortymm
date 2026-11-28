import { base, en, Faker } from '@faker-js/faker'
import { delay, http, HttpResponse } from 'msw'
import { getUsersUrl, usersPageSize, type User, type UsersPage } from '../components/users-query.ts'

// MSW handlers for GET /api/v1/users. `ok` is the default (see handlers.ts) and the dev server's
// (see dev-handlers.ts); a test swaps in another with `server.use(users.serverError())`, or serves
// its own users with `users.ok({ all: [...] })`.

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

// The cursor is the index of the page's first user; the client never reads it.
function pageOf(all: User[], request: Request): UsersPage {
  const cursor = new URL(request.url).searchParams.get('cursor')
  const start = cursor === null ? 0 : Number(atob(cursor))
  const end = start + usersPageSize
  return {
    data: all.slice(start, end),
    meta: { total: all.length, nextCursor: end < all.length ? btoa(String(end)) : null },
  }
}

const isFirstPage = (request: Request) => !new URL(request.url).searchParams.has('cursor')

export const users = {
  // `latency` (ms) makes loading visible on the dev server.
  ok: ({ all = allUsers, latency = 0 }: { all?: User[]; latency?: number } = {}) =>
    http.get(getUsersUrl(), async ({ request }) => {
      if (latency) await delay(latency)
      return HttpResponse.json<UsersPage>(pageOf(all, request))
    }),
  empty: () =>
    http.get(getUsersUrl(), ({ request }) => HttpResponse.json<UsersPage>(pageOf([], request))),
  serverError: () => http.get(getUsersUrl(), () => new HttpResponse(null, { status: 500 })),
  // The first page loads; every later one fails.
  nextPageError: () =>
    http.get(getUsersUrl(), ({ request }) =>
      isFirstPage(request)
        ? HttpResponse.json<UsersPage>(pageOf(allUsers, request))
        : new HttpResponse(null, { status: 500 }),
    ),
  // No response at all, as when the device is offline: fetch rejects with a TypeError.
  networkError: () => http.get(getUsersUrl(), () => HttpResponse.error()),
}
