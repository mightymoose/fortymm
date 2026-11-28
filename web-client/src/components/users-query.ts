import { infiniteQueryOptions } from '@tanstack/react-query'
import { z } from 'zod'

// GET /api/v1/users: every player the server knows, A–Z by username (then id), a page at a time.
// The api doesn't serve it yet, so there is no generated type or fetch function: this schema is
// the contract, and MSW serves it (src/mocks/users.ts) in tests and on the dev server.
export const user = z.object({
  // A computed player id.
  id: z.string().regex(/^[0-9a-f]{64}$/),
  username: z.string(),
  account: z.enum(['guest', 'approved']),
  matchCount: z.number().int().nonnegative(),
  // Null when they have no matches.
  lastPlayedAt: z.iso.datetime({ offset: true }).nullable(),
})

export type User = z.infer<typeof user>

export const usersPage = z.object({
  data: z.array(user),
  // `nextCursor` is opaque, and null on the last page.
  meta: z.object({ total: z.number().int().nonnegative(), nextCursor: z.string().nullable() }),
})

export type UsersPage = z.infer<typeof usersPage>

export const usersPageSize = 25

// With no cursor, the first page; with no arguments, the path alone, for MSW to match.
export function getUsersUrl(params?: { cursor: string | null; limit: number }) {
  if (!params) return '/api/v1/users'
  const search = new URLSearchParams({ limit: String(params.limit) })
  if (params.cursor !== null) search.set('cursor', params.cursor)
  return `/api/v1/users?${search}`
}

export const usersQuery = infiniteQueryOptions({
  queryKey: ['users'],
  queryFn: async ({ pageParam, signal }) => {
    const response = await fetch(getUsersUrl({ cursor: pageParam, limit: usersPageSize }), {
      signal,
    })
    if (!response.ok) throw new Error(`GET /api/v1/users: ${response.status}`)
    return usersPage.parse(await response.json())
  },
  initialPageParam: null as string | null,
  getNextPageParam: (last) => last.meta.nextCursor,
})

// fetch rejects with a TypeError only when no response came back at all: the device is offline,
// or the server can't be reached. An HTTP error status is a response, so it isn't one.
export function isNetworkError(error: unknown) {
  return error instanceof TypeError
}
