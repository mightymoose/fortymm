import type { QueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { MatchesScreen } from '../../../components/MatchesScreen.tsx'
import { localMatchesQuery } from '../../../components/local-matches-query.ts'
import {
  awaitingSignatureCountQuery,
  matchesQuery,
} from '../../../components/matches-query.ts'
import { whoamiQuery } from '../../../device/whoami-query.ts'

// This device's player, or undefined with no identity. Local (the device's key and the core), no
// network; a failure is no player, as the screen would have it.
async function playerOf(queryClient: QueryClient) {
  const whoami = await queryClient.ensureQueryData(whoamiQuery).catch(() => undefined)
  return whoami?.ok ? whoami.identity.playerId : undefined
}

export const Route = createFileRoute('/_app/matches/')({
  // `q` is the search, as typed; the router reads `?q=77` as a number, so it is coerced back.
  // `state` filters to the matches needing this device's player's signature; anything else is no
  // filter.
  validateSearch: z.object({
    q: z.coerce.string<unknown>().optional(),
    state: z.literal('needs-my-signature').optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => ({ q: search.q ?? '', state: search.state }),
  // Starts what the screen will show coming, on arriving or on a link's intent to come here,
  // alongside the screen's code: the list's first page (the matches to sign need this device's
  // player first; with none, the screen shows every match), the matches on this phone and, over
  // every match, the signature flash's count. It waits on nothing from the network: the screen's
  // own queries show it loading, or its error. Only into an empty cache (staleTime Infinity): once
  // a query has data, say from the link's preload, the screen's own query decides when to refetch
  // it. Not while on the screen (typing a search), where the list fetches what it shows.
  loader: async ({ context: { queryClient }, deps, cause }) => {
    if (cause === 'stay') return
    const search = deps.q.trim()
    void queryClient.prefetchQuery({ ...localMatchesQuery, staleTime: Infinity })
    if (deps.state === undefined) {
      void queryClient.prefetchInfiniteQuery({ ...matchesQuery(search, 'all'), staleTime: Infinity })
    }
    const me = await playerOf(queryClient)
    if (deps.state === undefined) {
      if (me !== undefined) {
        void queryClient.prefetchQuery({ ...awaitingSignatureCountQuery(me), staleTime: Infinity })
      }
    } else {
      const state = me === undefined ? 'all' : { awaitingSignatureFrom: me }
      void queryClient.prefetchInfiniteQuery({ ...matchesQuery(search, state), staleTime: Infinity })
    }
  },
  // The screen waits for the device's identity (whoamiQuery), which takes a moment on the first
  // screen after a page load: only the screen waits, not the layout around it.
  wrapInSuspense: true,
  component: MatchesScreen,
})
