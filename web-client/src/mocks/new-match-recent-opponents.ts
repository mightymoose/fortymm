import { delay, http, HttpResponse } from 'msw'
import { jsonApiMediaType } from '../components/players-query.ts'
import { type Opponent } from '../components/new-match/OpponentSelector/OpponentField/opponents-query.ts'
import {
  getRecentOpponentsUrl,
  recentOpponentsLimit,
  type RecentOpponentsDocument,
} from '../components/new-match/OpponentSelector/recent-opponents-query.ts'
import { allPlayers } from './players.ts'

// PROTOTYPE. MSW handlers for GET /api/v1/new-match/recent-opponents, as proposed: `recent`, most
// recent first, without `player`, at most 4.
function documentOf(recent: Opponent[], request: Request): RecentOpponentsDocument {
  const player = new URL(request.url).searchParams.get('player')
  return {
    data: recent
      .filter((p) => p.id !== player)
      .slice(0, recentOpponentsLimit)
      .map(({ id, username }) => ({ type: 'players', id, attributes: { username } })),
  }
}

// Five players spread through the list, most recent first.
const someRecent: Opponent[] = [97, 12, 54, 130, 31].map((i) => {
  const { id, username } = allPlayers[i]
  return { id, username }
})

export const newMatchRecentOpponents = {
  // `latency` (ms) makes loading visible on the dev server.
  ok: ({ recent = someRecent, latency = 0 }: { recent?: Opponent[]; latency?: number } = {}) =>
    http.get(getRecentOpponentsUrl(), async ({ request }) => {
      if (latency) await delay(latency)
      return HttpResponse.json(documentOf(recent, request), {
        headers: { 'Content-Type': jsonApiMediaType },
      })
    }),
  serverError: () =>
    http.get(getRecentOpponentsUrl(), () => new HttpResponse(null, { status: 500 })),
  networkError: () => http.get(getRecentOpponentsUrl(), () => HttpResponse.error()),
}
