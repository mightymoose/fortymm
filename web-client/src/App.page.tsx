import { createMemoryHistory, type RouterHistory } from '@tanstack/react-router'
import { act, render, waitFor } from '@testing-library/react'
import { onTestFinished } from 'vitest'
import { server } from './mocks/server.ts'
import { App } from './App.tsx'
import { AdminScreenPage } from './components/AdminScreen.page.tsx'
import { AppLayoutPage } from './components/AppLayout.page.tsx'
import { DashboardScreenPage } from './components/DashboardScreen.page.tsx'
import { DesignSystemContainersScreenPage } from './components/design-system/DesignSystemContainersScreen.page.tsx'
import { DesignSystemFormsScreenPage } from './components/design-system/DesignSystemFormsScreen.page.tsx'
import { DesignSystemMainScreenPage } from './components/design-system/DesignSystemMainScreen.page.tsx'
import { DesignSystemMatchScreenPage } from './components/design-system/DesignSystemMatchScreen.page.tsx'
import { DesignSystemMoreScreenPage } from './components/design-system/DesignSystemMoreScreen.page.tsx'
import { DesignSystemOverlaysScreenPage } from './components/design-system/DesignSystemOverlaysScreen.page.tsx'
import { DesignSystemRolesScreenPage } from './components/design-system/DesignSystemRolesScreen.page.tsx'
import { DesignSystemStatesScreenPage } from './components/design-system/DesignSystemStatesScreen.page.tsx'
import { HealthScreenPage } from './components/HealthScreen.page.tsx'
import { MatchScreenPage } from './components/MatchScreen.page.tsx'
import { MatchesScreenPage } from './components/MatchesScreen.page.tsx'
import { NewMatchScreenPage } from './components/NewMatchScreen.page.tsx'
import { NotFoundScreenPage } from './components/NotFoundScreen.page.tsx'
import { SettingsScreenPage } from './components/SettingsScreen.page.tsx'
import { PlayerScreenPage } from './components/PlayerScreen.page.tsx'
import { PlayersScreenPage } from './components/PlayersScreen.page.tsx'
import { ScoringScreenPage } from './components/ScoringScreen.page.tsx'
import { type AppRouter, createAppRouter } from './router.ts'
import { createTestQueryClient } from './testQueryClient.ts'

// Page object for the whole app, rendered with an in-memory history so a test can start at any path.
// The api is MSW's (see src/mocks/).
export class AppPage {
  readonly layout = new AppLayoutPage()
  readonly dashboard = new DashboardScreenPage()
  readonly matches = new MatchesScreenPage()
  readonly match = new MatchScreenPage()
  readonly newMatch = new NewMatchScreenPage()
  readonly scoring = new ScoringScreenPage()
  readonly players = new PlayersScreenPage()
  readonly player = new PlayerScreenPage()
  readonly admin = new AdminScreenPage()
  readonly settings = new SettingsScreenPage()
  readonly health = new HealthScreenPage()
  readonly notFound = new NotFoundScreenPage()
  readonly designSystem = {
    main: new DesignSystemMainScreenPage(),
    roles: new DesignSystemRolesScreenPage(),
    forms: new DesignSystemFormsScreenPage(),
    containers: new DesignSystemContainersScreenPage(),
    overlays: new DesignSystemOverlaysScreenPage(),
    match: new DesignSystemMatchScreenPage(),
    more: new DesignSystemMoreScreenPage(),
    states: new DesignSystemStatesScreenPage(),
  }

  private readonly history: RouterHistory

  private readonly router: AppRouter

  private constructor(history: RouterHistory, router: AppRouter) {
    this.history = history
    this.router = router
  }

  // Resolves once the router has loaded the route at the last of `paths`, so its screen is
  // already on the page. Any paths before it are earlier entries in the history, for back().
  static async render(...paths: string[]) {
    const history = createMemoryHistory({ initialEntries: paths.length ? paths : ['/'] })
    const queryClient = createTestQueryClient()
    const router = createAppRouter({ queryClient, history })
    await router.load()
    render(<App router={router} queryClient={queryClient} />)
    return new AppPage(history, router)
  }

  // Preloads the matches to sign as a link's intent to go there would; no link leads there (the
  // signature flash's Review navigates).
  async preloadMatchesToSign() {
    await act(() =>
      this.router.preloadRoute({ to: '/matches', search: { state: 'needs-my-signature' } }),
    )
  }

  // Watches the requests the api (MSW) gets from now until the test ends; `find` waits for one to
  // `pathname` ("/api/v1/players") with each of `params` in its query, and resolves with its URL.
  static watchRequests() {
    const seen: URL[] = []
    const record = ({ request }: { request: Request }) => {
      seen.push(new URL(request.url))
    }
    server.events.on('request:start', record)
    onTestFinished(() => server.events.removeListener('request:start', record))
    return {
      find: (pathname: string, params: Record<string, string> = {}) =>
        waitFor(() => {
          const url = seen.find(
            (each) =>
              each.pathname === pathname &&
              Object.entries(params).every(([key, value]) => each.searchParams.get(key) === value),
          )
          if (!url) throw new Error(`No request to ${pathname} with ${JSON.stringify(params)}`)
          return url
        }),
    }
  }

  // The address: the path and its search ("/players?q=me").
  get path() {
    const { pathname, search } = this.history.location
    return pathname + search
  }

  // The browser's Back.
  back() {
    act(() => this.history.back())
  }
}
