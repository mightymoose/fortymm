// The journal's browser tests (e2e/journal-*.spec.ts) drive the real save through this page: it
// is the app's own src/journal/append.ts, built alone by build.ts, so a test can save records the
// app does not yet make (the hello comes in slice 2). It exposes one function and nothing else.
import { append, type AppendResult } from '../../src/journal/append.ts'

declare global {
  interface Window {
    journalHarness: { append: (body: string, signature: string) => Promise<AppendResult> }
  }
}

function bytes(hex: string): Uint8Array {
  return new Uint8Array(hex.match(/../g)!.map((pair) => parseInt(pair, 16)))
}

// Bytes cross from the test as hex.
window.journalHarness = {
  append: (body, signature) => append({ body: bytes(body), signature: bytes(signature) }),
}
document.body.dataset.ready = 'true'
