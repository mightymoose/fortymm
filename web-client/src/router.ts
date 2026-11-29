import type { QueryClient } from '@tanstack/react-query'
import { createRouter, type RouterHistory } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen.ts'

// `queryClient` is the one the app renders with, so a route's loader can start its screen's
// requests into the same cache. Every link preloads where it goes on intent (hover, focus or
// touch): the route's code, and its loader's requests if it has one (the two lists). The query
// cache keeps what those requests bring, not the router: a preload's loader isn't reused on
// arriving but runs again, so a request the preload saw fail is made again behind the skeleton
// rather than shown as the screen's error. Tests pass a memory history to start the app at any
// path; the browser app uses the default.
export function createAppRouter({
  queryClient,
  history,
}: {
  queryClient: QueryClient
  history?: RouterHistory
}) {
  return createRouter({
    routeTree,
    context: { queryClient },
    history,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
  })
}

export type AppRouter = ReturnType<typeof createAppRouter>

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}
