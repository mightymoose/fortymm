import { helloAtLaunch } from '../journal/hello.ts'
import { syncCycle } from '../journal/sync.ts'
import { persistStorage } from './persist-storage.ts'

// What every page load does for the device, whatever the route: make sure this device has its
// signing key and that its journal holds a hello signed by it (journal/hello.ts), and ask the
// browser to keep the site's storage. main.tsx starts it once React has been asked to render. The
// key and the hello share one hold of the append lock, so anything else that needs that lock, such
// as the username (whoami, which reads the key), waits until the hello is saved or has failed. A
// step that fails is tried again on the next page load; a hello that cannot be saved stops
// nothing, and the key made for it is kept.
//
// Once the hello is saved or has failed, and the append lock is let go, one sync cycle sends what
// the journal holds (journal/sync.ts). Nothing on screen waits for it, the username included.
//
// Each step sets a User Timing mark once it settles, with its outcome as the mark's detail, so
// tests (and the performance panel) can see what happened: deviceKeyMark has a DeviceKeyResult
// without the keys, helloMark a HelloOutcome (or the key's failure), persistStorageMark a
// PersistStorageOutcome, syncMark a SyncResult.
export const deviceKeyMark = 'fortymm:device-key'
export const helloMark = 'fortymm:hello'
export const persistStorageMark = 'fortymm:persist-storage'
export const syncMark = 'fortymm:sync'

// Never rejects.
export async function land(): Promise<void> {
  await Promise.all([
    helloAtLaunch().then((result) => {
      const { key } = result
      const detail = key.ok ? { ok: true, outcome: key.outcome } : { ok: false, reason: key.reason }
      performance.mark(deviceKeyMark, { detail })
      // With no key, there is no hello either, for the same reason.
      const hello = result.key.ok ? result.hello : { hello: 'failed', reason: result.key.reason }
      performance.mark(helloMark, { detail: hello })
    }).then(async () => {
      performance.mark(syncMark, { detail: await syncCycle() })
    }),
    persistStorage().then((outcome) => {
      performance.mark(persistStorageMark, { detail: outcome })
    }),
  ])
}
