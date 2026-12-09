import { http, HttpResponse, type AnyHandler } from 'msw'
import { getOpponentsUrl } from '../components/new-match/OpponentSelector/OpponentField/opponents-query.ts'
import { getRecentOpponentsUrl } from '../components/new-match/OpponentSelector/recent-opponents-query.ts'
import { newMatchOpponents } from './new-match-opponents.ts'
import { newMatchRecentOpponents } from './new-match-recent-opponents.ts'
import { allPlayers } from './players.ts'
import { whoami } from '../device/whoami.ts'
import { allMatches, matches, withPlayer } from './matches.ts'

// The api as the dev server sees it (see src/main.tsx): only the endpoints the api doesn't serve
// yet, while the web client is built ahead of it. Every other request goes to the real api.
// Each handler here is temporary: delete it once the api serves that endpoint.
// PROTOTYPE: the New match page's two endpoints, as proposed: its recent opponents, and its search
// of all players, with this device's own player among them so leaving it out shows.
// `?mock=failed` or `?mock=offline` on the page's URL makes both fail that way.
const mockScenario = () => new URLSearchParams(location.search).get('mock')

const scenario = () => {
  if (mockScenario() === 'failed') return new HttpResponse(null, { status: 500 })
  if (mockScenario() === 'offline') return HttpResponse.error()
  return undefined
}

export const devHandlers: AnyHandler[] = [
  http.get(getRecentOpponentsUrl(), scenario),
  http.get(getOpponentsUrl(), scenario),
  newMatchRecentOpponents.ok({ latency: 900 }),
  newMatchOpponents.ok({
    latency: 900,
    all: async () => {
      const me = await whoami()
      const others = allPlayers.map(({ id, username }) => ({ id, username }))
      if (!me.ok) return others
      return [...others, { id: me.identity.playerId, username: me.identity.username }].sort(
        (a, b) => (a.username < b.username ? -1 : 1),
      )
    },
  }),
  // GET /api/v1/matches, slow enough to see the list loading, with this device's player in some of
  // the matches and asked to sign some, so "Needs your signature" shows. The handlers run in the
  // page, so they can work out the device's player as the app does. Its other players are the
  // unit tests' made-up ones (mocks/players.ts), not the real api's players list.
  matches.ok({
    latency: 800,
    all: async () => {
      const me = await whoami()
      if (!me.ok) return allMatches
      const { playerId, username } = me.identity
      return withPlayer(allMatches, { id: playerId, username })
    },
  }),
]
