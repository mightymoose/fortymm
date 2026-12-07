// The journal's browser tests (e2e/journal-*.spec.ts) drive the real save and the real hello at
// landing through this page: the app's own src/journal/append.ts and src/journal/hello.ts, built
// alone by build.ts, so a test can save records the app does not yet make. It exposes these
// functions and nothing else.
import { append, type AppendResult } from '../../src/journal/append.ts'
import { helloAtLaunch } from '../../src/journal/hello.ts'

// What a launch gives, without the keys themselves.
export type LaunchSummary = { key: string; hello: string }

declare global {
  interface Window {
    journalHarness: {
      append: (body: string, signature: string) => Promise<AppendResult>
      launch: () => Promise<LaunchSummary>
    }
  }
}

function bytes(hex: string): Uint8Array {
  return new Uint8Array(hex.match(/../g)!.map((pair) => parseInt(pair, 16)))
}

// Bytes cross from the test as hex.
window.journalHarness = {
  append: (body, signature) => append({ body: bytes(body), signature: bytes(signature) }),
  launch: async () => {
    const result = await helloAtLaunch()
    return {
      key: result.key.ok ? result.key.outcome : result.key.reason,
      hello: result.hello?.hello ?? 'none',
    }
  },
}
document.body.dataset.ready = 'true'
