import { type AnyHandler } from 'msw'
import { whoami } from '../device/whoami.ts'
import { allMatches, matches, withPlayer } from './matches.ts'

// The api as the dev server sees it (see src/main.tsx): only the endpoints the api doesn't serve
// yet, while the web client is built ahead of it. Every other request goes to the real api.
// Each handler here is temporary: delete it once the api serves that endpoint.
export const devHandlers: AnyHandler[] = [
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
