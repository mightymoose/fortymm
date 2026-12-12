// The web client's page objects, for the whole-stack journeys in /journeys (which mounts this
// directory). Keep them importing only types from @playwright/test: journeys has its own copy.
export { DevicePage, type SyncMark } from './device.page.ts'
export { HealthPage } from './health.page.ts'
export { AppLayoutPage } from './app-layout.page.ts'
export { DashboardPage } from './dashboard.page.ts'
export { PlayersPage } from './players.page.ts'
export { NewMatchPage } from './new-match.page.ts'
export { MatchesPage } from './matches.page.ts'
