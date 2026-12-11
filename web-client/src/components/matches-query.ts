import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { jsonApiMediaType } from './players-query.ts'

// GET /api/v1/matches: every match the server can show, newest first by when it was played (then
// id), a page at a time, as a JSON:API document like GET /api/v1/players'. Filters:
// `filter[player]`, the matches with a player whose username contains it, ignoring case;
// `filter[awaitingSignatureFrom]`, those waiting on that player's signature. `meta.page.total`
// counts the matches the filters keep. This schema is the contract: the api serves it
// (api/app/v1/matches.py), and MSW serves it (src/mocks/matches.ts) in tests;
// matches-query.contract.test.ts checks documents the api made against both. Parsing flattens each
// resource into a Match, so nothing past here sees JSON:API.

const id = z.string().regex(/^[0-9a-f]{64}$/)

// Players are embedded in the match rather than JSON:API relationships with `included`: a match
// is always shown with its players' usernames, and a player is never fetched through it.
const player = z.object({ id, username: z.string() })

const side = z.object({
  // One player, or a pair; or none, for an opponent nobody names. One side at most is empty.
  players: z.array(player),
  // Null before any game is scored, and for a match closed without a result.
  gamesWon: z.number().int().nonnegative().nullable(),
})

// Where the match's result is. Waiting for signatures names whose (player ids); official may be a
// correction that replaced an earlier result (its games won, side by side); not applied says why.
const status = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('scoring') }),
  z.object({ kind: z.literal('awaitingSignature'), from: z.array(id).min(1) }),
  z.object({
    kind: z.literal('official'),
    replaced: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).nullable(),
  }),
  z.object({ kind: z.literal('notApplied'), reason: z.enum(['closed', 'superseded', 'notAllowed']) }),
  z.object({ kind: z.literal('closed') }),
])

const matchObject = z.object({
  type: z.literal('matches'),
  // A computed match id.
  id,
  attributes: z.object({
    playedAt: z.iso.datetime({ offset: true }),
    bestOf: z
      .number()
      .int()
      .positive()
      .refine((n) => n % 2 === 1, 'best of an odd number of games'),
    rated: z.boolean(),
    sides: z
      .tuple([side, side])
      .refine((sides) => sides.some((s) => s.players.length > 0), 'one side has a player'),
    status,
  }),
})

// A signature is awaited from players of the match, so each id is swapped for its player.
export const matchResource = matchObject.transform(
  ({ id, attributes: { status, ...attributes } }, context): Match => {
    if (status.kind !== 'awaitingSignature') return { id, ...attributes, status }
    const players = attributes.sides.flatMap((side) => side.players)
    const from = status.from.flatMap((playerId) => players.find((p) => p.id === playerId) ?? [])
    if (from.length !== status.from.length) {
      context.addIssue({ code: 'custom', message: 'awaits a signature from a non-player' })
      return z.NEVER
    }
    return { id, ...attributes, status: { kind: status.kind, from } }
  },
)

export type MatchResource = z.input<typeof matchResource>
// A player of a match saved on this phone may have only its generated username, which is
// provisional until the server first sees the player: then only its four-character ending is
// certain (on a clash the server lengthens it).
export type Player = z.output<typeof player> & { provisional?: true }
// As the server says it, but waiting for the players themselves (at least one) rather than ids;
// or a match saved on this phone that the server hasn't got yet, whose result counts for nothing
// until it has.
export type MatchStatus =
  | Exclude<z.output<typeof status>, { kind: 'awaitingSignature' }>
  | { kind: 'awaitingSignature'; from: Player[] }
  | { kind: 'onThisPhone' }
export type MatchSide = { players: Player[]; gamesWon: number | null }
export type Match = Omit<z.output<typeof matchObject>['attributes'], 'status' | 'sides'> & {
  id: string
  sides: [MatchSide, MatchSide]
  status: MatchStatus
}

// The server's order: newest first by when it was played, then id.
export function newestFirst(a: Match, b: Match) {
  // As instants: the strings may have different offsets.
  const [at, bt] = [Date.parse(a.playedAt), Date.parse(b.playedAt)]
  if (at !== bt) return at > bt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export const matchesDocument = z
  .object({
    data: z.array(matchResource),
    meta: z.object({ page: z.object({ total: z.number().int().nonnegative() }) }),
    // `next` is null on the last page.
    links: z.object({ self: z.string(), next: z.string().nullable() }),
  })
  .transform(({ data, meta, links }) => ({
    matches: data,
    total: meta.page.total,
    next: links.next,
  }))

export type MatchesDocument = z.input<typeof matchesDocument>

export const matchesPageSize = 25

// Which matches a list shows besides its search: all of them, or those waiting on a player's
// signature.
export type MatchesState = 'all' | { awaitingSignatureFrom: string }

// The filters, each left out when it keeps everything; paging as GET /api/v1/players'. With no
// arguments, the path alone, for MSW to match.
export function getMatchesUrl(params?: {
  search: string
  state: MatchesState
  size: number
  after?: string
}) {
  if (!params) return '/api/v1/matches'
  const query = new URLSearchParams()
  if (params.search !== '') query.set('filter[player]', params.search)
  if (params.state !== 'all') {
    query.set('filter[awaitingSignatureFrom]', params.state.awaitingSignatureFrom)
  }
  query.set('page[size]', String(params.size))
  if (params.after !== undefined) query.set('page[after]', params.after)
  return `/api/v1/matches?${query}`
}

async function fetchMatches(url: string, signal: AbortSignal) {
  const response = await fetch(url, { headers: { Accept: jsonApiMediaType }, signal })
  if (!response.ok) throw new Error(`GET /api/v1/matches: ${response.status}`)
  return matchesDocument.parse(await response.json())
}

// The matches with a player whose username contains `search`, already trimmed (every match, when
// it is empty), that `state` keeps.
export function matchesQuery(search: string, state: MatchesState) {
  return infiniteQueryOptions({
    queryKey: ['matches', { search, state }],
    queryFn: ({ pageParam, signal }) => fetchMatches(pageParam, signal),
    initialPageParam: getMatchesUrl({ search, state, size: matchesPageSize }),
    getNextPageParam: (last) => last.next,
  })
}

// How many matches wait on this player's signature: the total alone, from a page of one.
export function awaitingSignatureCountQuery(playerId: string) {
  const state = { awaitingSignatureFrom: playerId }
  return queryOptions({
    queryKey: ['matches', { search: '', state }, 'total'],
    queryFn: async ({ signal }) =>
      (await fetchMatches(getMatchesUrl({ search: '', state, size: 1 }), signal)).total,
  })
}
