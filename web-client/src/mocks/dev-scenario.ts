// Dev server only (see src/main.tsx), and deleted with the dev handlers once the api serves these
// endpoints: how the mocked endpoints answer, picked with `?mock=<name>` on any page.

export const scenarios = [
  'ok',
  'slow',
  'empty',
  'server-error',
  'next-page-error',
  'no-response',
  'no-phone-matches',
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
