// Dev server only (see src/main.tsx), and deleted with the dev handlers once the api serves these
// endpoints: how the mocked endpoints answer, picked with `?mock=<name>` on any page.

import { onlineManager } from '@tanstack/react-query'

export const scenarios = [
  'ok',
  'slow',
  'empty',
  'server-error',
  'next-page-error',
  'no-response',
  'no-phone-matches',
  'offline',
  'goes-offline',
] as const

export type Scenario = (typeof scenarios)[number]

export function parseScenario(name: string | null): Scenario {
  return scenarios.find((scenario) => scenario === name) ?? 'ok'
}

const key = 'fortymm.mock-scenario'

// Read from the address once and kept in sessionStorage, since the list screens rewrite their own
// search params: it lasts the tab's reloads and navigation until `?mock=ok`.
export function takeScenario(): Scenario {
  const url = new URL(location.href)
  const asked = url.searchParams.get('mock')
  if (asked !== null) {
    const scenario = parseScenario(asked)
    if (asked !== '' && scenario !== asked) {
      console.warn(`[mock] no scenario "${asked}"; one of ${scenarios.join(', ')}`)
    }
    try {
      if (scenario === 'ok') sessionStorage.removeItem(key)
      else sessionStorage.setItem(key, scenario)
    } catch {
      // No storage: the scenario lasts until the next reload.
    }
    url.searchParams.delete('mock')
    history.replaceState(history.state, '', url)
    return announce(scenario)
  }
  try {
    return announce(parseScenario(sessionStorage.getItem(key)))
  } catch {
    return 'ok'
  }
}

function announce(scenario: Scenario) {
  if (scenario !== 'ok') console.info(`[mock] scenario: ${scenario} — ?mock=ok to reset`)
  return scenario
}

// TanStack Query's online state for the offline scenarios, replacing the browser's own (see
// lib/follow-browser-online.ts): `offline` is offline from the start until `?mock=ok`, and
// `goes-offline` loads the first page online, goes offline 2 s in, and comes back 20 s later, so
// the list end's offline line and the held next page can be seen.
export function simulateOnline(scenario: Scenario) {
  if (scenario === 'offline') {
    onlineManager.setEventListener((setOnline) => {
      setOnline(false)
      return undefined
    })
  }
  if (scenario === 'goes-offline') {
    onlineManager.setEventListener((setOnline) => {
      const offline = setTimeout(() => {
        console.info('[mock] offline now, back online in 20 s')
        setOnline(false)
      }, 2000)
      const online = setTimeout(() => {
        console.info('[mock] back online')
        setOnline(true)
      }, 22000)
      return () => {
        clearTimeout(offline)
        clearTimeout(online)
      }
    })
  }
}
