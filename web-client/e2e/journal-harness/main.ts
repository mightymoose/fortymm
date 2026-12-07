// The journal's browser tests (e2e/journal-*.spec.ts, e2e/sync-*.spec.ts) drive the real save, the
// real hello at landing and the real sync cycle through this page: the app's own
// src/journal/append.ts, src/journal/hello.ts and src/journal/sync.ts, built alone by build.ts, so
// a test can save records the app does not yet make, and stop a cycle dead at one of its steps.
// It exposes these functions and nothing else.
import { append, type AppendResult } from '../../src/journal/append.ts'
import { helloAtLaunch } from '../../src/journal/hello.ts'
import { syncCycle, type SyncResult, type SyncStep } from '../../src/journal/sync.ts'
import { whoami } from '../../src/device/whoami.ts'

// What a launch gives, without the keys themselves.
export type LaunchSummary = { key: string; hello: string }

declare global {
  interface Window {
    journalHarness: {
      append: (body: string, signature: string) => Promise<AppendResult>
      launch: () => Promise<LaunchSummary>
      sync: (hangAt?: SyncStep, tellAt?: SyncStep) => Promise<SyncResult>
      username: () => Promise<string | undefined>
    }
    reportHung: () => Promise<void>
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
  // One cycle. Given a step to hang at, the tab stops dead there, looping for ever where it stands,
  // so a kill lands exactly there; the test is told first. Given a step to tell at, the test is
  // told when the cycle reaches it, and the cycle goes on.
  sync: (hangAt, tellAt) =>
    syncCycle({
      pause: async (step) => {
        if (step === tellAt) void window.reportHung()
        if (step !== hangAt) return
        void window.reportHung()
        for (;;) {
          // Never returns: the tab is frozen here until it is killed.
        }
      },
    }),
  username: async () => {
    const result = await whoami()
    return result.ok ? result.identity.username : undefined
  },
}
document.body.dataset.ready = 'true'
