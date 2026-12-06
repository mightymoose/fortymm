import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { PlayersScreen } from '../../../components/PlayersScreen.tsx'
import { playersQuery } from '../../../components/players-query.ts'

export const Route = createFileRoute('/_app/players/')({
  // `q` is the search, as typed. The router reads `?q=77` as a number, so it is coerced back.
  validateSearch: z.object({ q: z.coerce.string<unknown>().optional() }),
  loaderDeps: ({ search }) => ({ q: search.q ?? '' }),
  // Starts the list's first page coming, on arriving or on a link's intent to come here, alongside
  // the screen's code, without waiting for it: the screen's own query shows it loading, or its
  // error. Only into an empty cache (staleTime Infinity): once a page is in, say from the link's
  // preload, the screen's own query decides when to refetch it. Not while on the screen (typing a
  // search), where the list fetches what it shows.
  loader: ({ context, deps, cause }) => {
    if (cause === 'stay') return
    void context.queryClient.prefetchInfiniteQuery({
      ...playersQuery(deps.q.trim()),
      staleTime: Infinity,
    })
  },
  component: PlayersScreen,
})
