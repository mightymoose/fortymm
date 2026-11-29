import type { QueryClient } from '@tanstack/react-query'
import { createRouter, type RouterHistory } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen.ts'

// `queryClient` is the one the app renders with, so a route's loader can start its screen's
// requests into the same cache. Every link preloads where it goes on intent (hover, focus or
// touch): the route's code, and its loader's requests if it has one (the two lists). Tests pass a
// memory history to start the app at any path; the browser app uses the default.
export function createAppRouter({
  queryClient,
  history,
}: {
  queryClient: QueryClient
  history?: RouterHistory
}) {
  return createRouter({ routeTree, context: { queryClient }, history, defaultPreload: 'intent' })
}

export type AppRouter = ReturnType<typeof createAppRouter>

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}
