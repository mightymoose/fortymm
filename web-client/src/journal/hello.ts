import { loadCore, type Core } from '../core/load-core.ts'
import {
  keptOrMade,
  type DeviceKeyFailure,
  type DeviceKeyPair,
  type DeviceKeyResult,
} from '../device/device-key.ts'
import { deviceEnvironment } from '../device/environment.ts'
import { appendLock } from '../device/locks.ts'
import { commitWithKey, type CommitFailure, type CommitOptions } from './commit.ts'
import { openJournal, readEntries } from './journal-database.ts'

// What landing does for the device (land.ts): make sure it has its key and that its journal
// holds a hello signed by that key (design 4, kinds: "Sent in the background at first launch so the
// server can confirm the generated username early. Never required."). All in one hold of the
// append lock: the key kept or made, the journal searched for a hello by it, and one committed if
// there is none. So many tabs landing at once save one hello between them, a second launch saves
// none, and a launch killed before its hello was saved makes it on the next.
//
// The search counts a hello only if it passes the core's check in this build's environment: a hello
// made for another environment introduces the key to another server, so this one gets its own.
//
// A hello is never required. If the key is made but the hello cannot be (no environment, no core,
// a full or failing journal, a signer that fails), the key is kept, the outcome says why, and the
// next launch tries again. With no Web Locks there is neither: the key is made only inside
// the append lock, so that two tabs cannot each make one (device-key.ts), and the username, which
// comes from the key, cannot show.

// The hello's kind number (core/FORMAT.md section 2).
const helloKind = 1n

// - saved: no hello by this key was in the journal, and now one is.
// - already-saved: the journal holds a hello by this key.
// - failed: there is none, and none could be saved; `reason` says why.
export type HelloOutcome =
  | { hello: 'saved'; id: string }
  | { hello: 'already-saved' }
  | { hello: 'failed'; reason: CommitFailure['reason'] }

export type LaunchResult =
  | { key: Extract<DeviceKeyResult, { ok: true }>; hello: HelloOutcome }
  | { key: { ok: false; reason: DeviceKeyFailure }; hello?: undefined }

// The key and the hello. Never throws.
export async function helloAtLaunch(options: CommitOptions = {}): Promise<LaunchResult> {
  if (globalThis.crypto?.subtle === undefined) return keyFailed('signing-unavailable')
  if (globalThis.indexedDB === undefined) return keyFailed('storage-unavailable')
  if (globalThis.navigator?.locks === undefined) return keyFailed('locks-unavailable')
  try {
    return await navigator.locks.request(appendLock, async () => {
      await options.pause?.('locked')
      const key = await keptOrMade()
      if (!key.ok) return keyFailed(key.reason)
      const ready = await prepare(key.pair)
      if ('hello' in ready) return { key, hello: ready }
      const found = await lookFor(ready)
      if (found !== undefined) return { key, hello: found }
      return { key, hello: await save(ready, key.pair, options) }
    })
  } catch {
    // The lock request itself was refused, or a pause stopped it.
    return keyFailed('storage-unavailable')
  }
}

function keyFailed(reason: DeviceKeyFailure): LaunchResult {
  return { key: { ok: false, reason } }
}

// What looking and saving need: the environment, the core, and the key's public half.
type Ready = { environment: number; core: Core; signer: Uint8Array }
type Failed = Extract<HelloOutcome, { hello: 'failed' }>

async function prepare(pair: DeviceKeyPair): Promise<Ready | Failed> {
  const environment = deviceEnvironment()
  if (environment === undefined) return { hello: 'failed', reason: 'no-environment' }
  let core: Core
  try {
    core = await loadCore()
  } catch {
    return { hello: 'failed', reason: 'core-unavailable' }
  }
  let signer: Uint8Array
  try {
    signer = core.compress_public_key(
      new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
    )
  } catch {
    return { hello: 'failed', reason: 'signing-unavailable' }
  }
  return { environment, core, signer }
}

// The outcome if the journal already holds a hello by this key, or cannot be read; undefined if it
// holds none.
async function lookFor({ environment, core, signer }: Ready): Promise<HelloOutcome | undefined> {
  try {
    return (await journalHoldsHelloBy(core, signer, environment))
      ? { hello: 'already-saved' }
      : undefined
  } catch {
    return { hello: 'failed', reason: 'storage-unavailable' }
  }
}

// Commits a hello. Throws only what a pause throws.
async function save(
  { environment, core }: Ready,
  pair: DeviceKeyPair,
  options: CommitOptions,
): Promise<HelloOutcome> {
  const committed = await commitWithKey(core, environment, pair, { kind: 'hello' }, options)
  return committed.ok
    ? { hello: 'saved', id: committed.id }
    : { hello: 'failed', reason: committed.reason }
}

// Whether the journal holds a hello signed by `signer` (its 33-byte key), as the core reads each
// entry. Rejects if the journal cannot be read.
async function journalHoldsHelloBy(
  core: Core,
  signer: Uint8Array,
  environment: number,
): Promise<boolean> {
  const database = await openJournal()
  try {
    const entries = await readEntries(database)
    return entries.some((entry) => {
      const report = core.check_record(entry.body, entry.signature, environment, [])
      return (
        report.check.check === 'passed' &&
        report.kindNumber === helloKind &&
        sameBytes(report.check.signer.key, signer)
      )
    })
  } finally {
    database.close()
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}
