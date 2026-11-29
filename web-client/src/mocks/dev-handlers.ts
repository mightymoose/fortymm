import type { AnyHandler } from 'msw'
import { whoami } from '../device/whoami.ts'
import type { Scenario } from './dev-scenario.ts'
import { allMatches, matches, withPlayer } from './matches.ts'
import { users } from './users.ts'

// The api as the dev server sees it (see src/main.tsx): only the endpoints the api doesn't serve
// yet, while the web client is built ahead of it. Every other request goes to the real api.
// Each handler here is temporary: delete it once the api serves that endpoint.
export function devHandlers(scenario: Scenario): AnyHandler[] {
  return answers[scenario]()
}

// GET /api/v1/users and GET /api/v1/matches, each page `latency` ms late so loading shows. The
// matches have this device's player in some of them, asked to sign some, so "Needs your
// signature" shows. The handlers run in the page, so they can work out the player as the app does.
const answered = (latency: number) => [
  users.ok({ latency }),
  matches.ok({
    latency,
    all: async () => {
      const me = await whoami()
      if (!me.ok) return allMatches
      const { playerId, username } = me.identity
      return withPlayer(allMatches, { id: playerId, username })
    },
  }),
]

const answers: Record<Scenario, () => AnyHandler[]> = {
  ok: () => answered(800),
  slow: () => answered(4000),
  empty: () => [users.empty(), matches.empty()],
  'server-error': () => [users.serverError(), matches.serverError()],
  'next-page-error': () => [users.nextPageError(), matches.nextPageError()],
  'no-response': () => [users.networkError(), matches.networkError()],
  'no-phone-matches': () => answered(800),
  // Offline nothing would reach the server; anything sent anyway gets no response.
  offline: () => [users.networkError(), matches.networkError()],
  'goes-offline': () => answered(800),
}
