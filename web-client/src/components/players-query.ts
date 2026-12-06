import { infiniteQueryOptions } from '@tanstack/react-query'
import { z } from 'zod'

// GET /api/v1/players: every player the server knows, A–Z by username (then id), a page at a
// time, as a JSON:API document. `filter[username]` keeps only those whose username contains it,
// ignoring case (as findIgnoringCase does), in the same order; `meta.page.total` then counts
// them. This schema is the contract: MSW serves it (src/mocks/players.ts) in tests and on the dev
// server, and players-query.contract.test.ts checks it and the mock against documents the real
// api made (api/contract/players.json). Parsing flattens each resource into a Player, so nothing
// past here sees JSON:API.
export const jsonApiMediaType = 'application/vnd.api+json'

export const playerResource = z
  .object({
    type: z.literal('players'),
    // A computed player id.
    id: z.string().regex(/^[0-9a-f]{64}$/),
    attributes: z.object({
      username: z.string(),
      matchCount: z.number().int().nonnegative(),
      // Null when they have no matches.
      lastPlayedAt: z.iso.datetime({ offset: true }).nullable(),
    }),
  })
  .transform(({ id, attributes }) => ({ id, ...attributes }))

export type PlayerResource = z.input<typeof playerResource>
export type Player = z.output<typeof playerResource>

export const playersDocument = z
  .object({
    data: z.array(playerResource),
    meta: z.object({ page: z.object({ total: z.number().int().nonnegative() }) }),
    // `next` is null on the last page.
    links: z.object({ self: z.string(), next: z.string().nullable() }),
  })
  .transform(({ data, meta, links }) => ({
    players: data,
    total: meta.page.total,
    next: links.next,
  }))

export type PlayersDocument = z.input<typeof playersDocument>

export const playersPageSize = 25

// The search is JSON:API's `filter[username]`, left out when empty; paging is its cursor
// pagination: `page[size]`, and `page[after]`, the opaque cursor from the previous page's
// `links.next`, which keeps the filter. With no arguments, the path alone, for MSW to match.
export function getPlayersUrl(params?: { search: string; size: number; after?: string }) {
  if (!params) return '/api/v1/players'
  const query = new URLSearchParams()
  if (params.search !== '') query.set('filter[username]', params.search)
  query.set('page[size]', String(params.size))
  if (params.after !== undefined) query.set('page[after]', params.after)
  return `/api/v1/players?${query}`
}

// The players whose username contains `search`, already trimmed; every player when it is empty.
export function playersQuery(search: string) {
  return infiniteQueryOptions({
    queryKey: ['players', { search }],
    queryFn: async ({ pageParam, signal }) => {
      const response = await fetch(pageParam, { headers: { Accept: jsonApiMediaType }, signal })
      if (!response.ok) throw new Error(`GET /api/v1/players: ${response.status}`)
      return playersDocument.parse(await response.json())
    },
    initialPageParam: getPlayersUrl({ search, size: playersPageSize }),
    getNextPageParam: (last) => last.next,
  })
}
