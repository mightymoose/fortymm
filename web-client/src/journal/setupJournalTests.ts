// Vitest setup for the journal's tests (the `journal` project in vite.config.ts), which run in
// plain Node for its real Web Locks. IndexedDB is fake-indexeddb, a new empty one before every
// test, so each test starts as a new device. It holds everything in memory and cannot lose a
// committed write, so these tests show order, state and what is left alone, never durability.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, vi } from 'vitest'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

// The core loads its .wasm from disk (see src/core/__mocks__/load-core.ts).
vi.mock('../core/load-core.ts')
