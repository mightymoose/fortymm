import { queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { type RecentOpponentsDocument as GeneratedDocument } from '../../../../api/generated.ts'
import { jsonApiMediaType } from '../../../players-query.ts'

// GET /api/v1/new-match/recent-opponents?player=<id>, the New match page's own endpoint for its
// panel of recent opponents (api/app/v1/new_match.py): at most 4 players (what the panel shows),
// never `player`. For now the server picks them at random on every request; decided: the players
// `player` played most recently, most recent first. MSW serves it in tests
// (src/mocks/new-match-recent-opponents.ts).
export const recentOpponentsLimit = 4

const recentOpponentsBody = z.object({
  data: z.array(
    z.object({
      type: z.literal('players'),
      id: z.string().regex(/^[0-9a-f]{64}$/),
      attributes: z.object({ username: z.string() }),
    }),
  ),
}) satisfies z.ZodType<GeneratedDocument>

const recentOpponentsDocument = recentOpponentsBody.transform(({ data }) =>
  data.map(({ id, attributes }) => ({ id, username: attributes.username })),
)

export type RecentOpponentsDocument = z.input<typeof recentOpponentsDocument>

export function getRecentOpponentsUrl(player?: string) {
  if (player === undefined) return '/api/v1/new-match/recent-opponents'
  return `/api/v1/new-match/recent-opponents?${new URLSearchParams({ player })}`
}

// `player`'s recent opponents, or anyone's when the device has no player yet.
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
