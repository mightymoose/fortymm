import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { jsonApiMediaType } from '../../../players-query.ts'

// PROTOTYPE. GET /api/v1/new-match/opponents?player=<id>&filter[username]=<text>, the New match
// page's own endpoint for searching all players, as proposed: the players whose username contains
// the text, A–Z, at most 10, never `player` (this device's player), and `meta.more` says whether
// more matched. Its recent opponents are a separate endpoint (recent-opponents-query.ts). Served by
// the dev server's mock (src/mocks/new-match-opponents.ts) until the api has it.
export const opponentsLimit = 10

const opponentsDocument = z
  .object({
    data: z.array(
      z.object({
        type: z.literal('players'),
        id: z.string().regex(/^[0-9a-f]{64}$/),
        attributes: z.object({ username: z.string() }),
      }),
    ),
    meta: z.object({ more: z.boolean() }),
  })
  .transform(({ data, meta }) => ({
    opponents: data.map(({ id, attributes }) => ({ id, username: attributes.username })),
    more: meta.more,
  }))

export type OpponentsDocument = z.input<typeof opponentsDocument>
export type Opponent = z.output<typeof opponentsDocument>['opponents'][number]

export function getOpponentsUrl(params?: { search?: string; player?: string }) {
  if (!params) return '/api/v1/new-match/opponents'
  const query = new URLSearchParams()
  if (params.player !== undefined) query.set('player', params.player)
  if (params.search) query.set('filter[username]', params.search)
  return `/api/v1/new-match/opponents?${query}`
}

async function fetchOpponents(url: string, signal: AbortSignal) {
  const response = await fetch(url, { headers: { Accept: jsonApiMediaType }, signal })
  if (!response.ok) throw new Error(`GET opponents: ${response.status}`)
  return opponentsDocument.parse(await response.json())
}

// The opponents matching `search` (trimmed, not empty), never `player`. While a new search loads,
// the last one's results stay.
export function opponentsQuery(search: string, player: string | undefined) {
  return queryOptions({
    queryKey: ['new-match', 'opponents', search, player ?? null],
    queryFn: ({ signal }) => fetchOpponents(getOpponentsUrl({ search, player }), signal),
    placeholderData: keepPreviousData,
  })
}

