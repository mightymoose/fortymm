import { delay, http, HttpResponse } from 'msw'
import { findIgnoringCase } from '../lib/find-ignoring-case.ts'
import { jsonApiMediaType } from '../components/players-query.ts'
import {
  getOpponentsUrl,
  opponentsLimit,
  type OpponentsDocument,
} from '../components/new-match/OpponentSelector/OpponentField/opponents-query.ts'
import { type Opponent } from '../components/new-match/opponent.ts'
import { allPlayers } from './players.ts'

// MSW handlers for GET /api/v1/new-match/opponents, for tests, as the api serves it: the players whose
// username contains the search, A–Z, at most 10, never `player`.
function documentOf(all: Opponent[], request: Request): OpponentsDocument {
  const params = new URL(request.url).searchParams
  const search = (params.get('filter[username]') ?? '').trim()
  const player = params.get('player')
  const found = all.filter(
    (p) => p.id !== player && findIgnoringCase(p.username, search) !== undefined,
  )
  return {
    data: found
      .slice(0, opponentsLimit)
      .map(({ id, username }) => ({ type: 'players', id, attributes: { username } })),
    meta: { more: found.length > opponentsLimit },
  }
}

const everyone: Opponent[] = allPlayers.map(({ id, username }) => ({ id, username }))

export const newMatchOpponents = {
  // `latency` (ms) makes loading visible on the dev server; `all` adds players (this device's).
  ok: ({
    all = async () => everyone,
    latency = 0,
  }: { all?: () => Promise<Opponent[]>; latency?: number } = {}) =>
    http.get(getOpponentsUrl(), async ({ request }) => {
      if (latency) await delay(latency)
      return HttpResponse.json(documentOf(await all(), request), {
        headers: { 'Content-Type': jsonApiMediaType },
      })
    }),
  // `search`: only searches for that text fail (others go on to the next handler); `once`: only the
  // first of them, so Try again works.
  serverError: ({ search, once = false }: { search?: string; once?: boolean } = {}) => {
    let failed = false
    return http.get(getOpponentsUrl(), ({ request }) => {
      const searched = new URL(request.url).searchParams.get('filter[username]')
      if (search !== undefined && searched !== search) return undefined
      if (once && failed) return undefined
      failed = true
      return new HttpResponse(null, { status: 500 })
    })
  },
  networkError: () => http.get(getOpponentsUrl(), () => HttpResponse.error()),
}
