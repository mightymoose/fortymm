import { infiniteQueryOptions } from '@tanstack/react-query'
import { z } from 'zod'

// GET /api/v1/users: every player the server knows, A–Z by username (then id), a page at a time,
// as a JSON:API document. The api doesn't serve it yet, so there is no generated type or fetch
// function: this schema is the contract, and MSW serves it (src/mocks/users.ts) in tests and on
// the dev server. Parsing flattens each resource into a User, so nothing past here sees JSON:API.
export const jsonApiMediaType = 'application/vnd.api+json'

export const userResource = z
  .object({
    type: z.literal('users'),
    // A computed player id.
    id: z.string().regex(/^[0-9a-f]{64}$/),
    attributes: z.object({
      username: z.string(),
      account: z.enum(['guest', 'approved']),
      matchCount: z.number().int().nonnegative(),
      // Null when they have no matches.
      lastPlayedAt: z.iso.datetime({ offset: true }).nullable(),
    }),
  })
  .transform(({ id, attributes }) => ({ id, ...attributes }))

export type UserResource = z.input<typeof userResource>
export type User = z.output<typeof userResource>

export const usersDocument = z
  .object({
    data: z.array(userResource),
    meta: z.object({ total: z.number().int().nonnegative() }),
    // `next` is null on the last page.
    links: z.object({ self: z.string(), next: z.string().nullable() }),
  })
  .transform(({ data, meta, links }) => ({ users: data, total: meta.total, next: links.next }))

export type UsersDocument = z.input<typeof usersDocument>

export const usersPageSize = 25

// JSON:API's cursor pagination: `page[size]`, and `page[after]`, the opaque cursor from the
// previous page's `links.next`. With no arguments, the path alone, for MSW to match.
export function getUsersUrl(page?: { size: number; after?: string }) {
  if (!page) return '/api/v1/users'
  const search = new URLSearchParams({ 'page[size]': String(page.size) })
  if (page.after !== undefined) search.set('page[after]', page.after)
  return `/api/v1/users?${search}`
}

export const usersQuery = infiniteQueryOptions({
  queryKey: ['users'],
  queryFn: async ({ pageParam, signal }) => {
    const response = await fetch(pageParam, { headers: { Accept: jsonApiMediaType }, signal })
    if (!response.ok) throw new Error(`GET /api/v1/users: ${response.status}`)
    return usersDocument.parse(await response.json())
  },
  initialPageParam: getUsersUrl({ size: usersPageSize }),
  getNextPageParam: (last) => last.next,
})

// fetch rejects with a TypeError only when no response came back at all: the device is offline,
// or the server can't be reached. An HTTP error status is a response, so it isn't one.
export function isNetworkError(error: unknown) {
  return error instanceof TypeError
}
