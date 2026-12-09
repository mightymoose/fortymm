import { queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { jsonApiMediaType } from '../../players-query.ts'

// PROTOTYPE. GET /api/v1/new-match/recent-opponents?player=<id>, the New match page's own endpoint
// for its panel of recent opponents, as proposed: the players `player` played most recently, most
// recent first, at most 4 (what the panel shows), never `player`. Served by the dev server's mock
// (src/mocks/new-match-recent-opponents.ts) until the api has it.
export const recentOpponentsLimit = 4

const recentOpponentsDocument = z
  .object({
    data: z.array(
      z.object({
        type: z.literal('players'),
        id: z.string().regex(/^[0-9a-f]{64}$/),
        attributes: z.object({ username: z.string() }),
      }),
    ),
  })
  .transform(({ data }) => data.map(({ id, attributes }) => ({ id, username: attributes.username })))

export type RecentOpponentsDocument = z.input<typeof recentOpponentsDocument>

export function getRecentOpponentsUrl(player?: string) {
  if (player === undefined) return '/api/v1/new-match/recent-opponents'
  return `/api/v1/new-match/recent-opponents?${new URLSearchParams({ player })}`
}

// `player`'s recent opponents, most recent first.
export function recentOpponentsQuery(player: string | undefined) {
  return queryOptions({
    queryKey: ['new-match', 'recent-opponents', player ?? null],
    queryFn: async ({ signal }) => {
      const response = await fetch(getRecentOpponentsUrl(player), {
        headers: { Accept: jsonApiMediaType },
        signal,
      })
      if (!response.ok) throw new Error(`GET recent opponents: ${response.status}`)
      return recentOpponentsDocument.parse(await response.json())
    },
  })
}
