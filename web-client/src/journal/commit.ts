import { loadCore, type Core } from '../core/load-core.ts'
import { keptOrMade, type DeviceKeyFailure, type DeviceKeyPair } from '../device/device-key.ts'
import { deviceEnvironment } from '../device/environment.ts'
import { appendLock } from '../device/locks.ts'
import { appendInsideLock, type AppendFailure, type AppendOutcome } from './append.ts'

// Signing a new record with this device's key (design 4.4 and 5.3, `commit`): inside the append
// lock, as the design and the trace model have it (BeginCommit, CreateDeviceKey and WriteEntry in
// requirements/tla/Journal.tla),
// 1. the device key, kept or made (device-key.ts's keptOrMade, which every maker of the key calls
//    inside this lock);
// 2. 8 bytes from crypto.getRandomValues, the record's random value, which no caller can set;
// 3. the body, built by the core, with the device clock as its display-only clock reading;
// 4. the signature, by WebCrypto with the device key;
// 5. the signature converted by the core to the form records store (low s);
// 6. then append.ts's own check of the whole record, and its write.
// Committing the same draft twice makes two records, with two random values and two ids.

// What a feature asks to sign: a hello, or a match. A match's two sides are lists of 32-byte
// player ids, each in the order to write it; one may be empty, never both, and a rated match needs
// a player on both (design 4, "Rated needs two sides"). Which side is whose is the feature's
// choice: nothing may assume the signer's player is on the first.
export type Draft =
  | { kind: 'hello' }
  | {
      kind: 'match'
      sides: [Uint8Array[], Uint8Array[]]
      bestOf: 1 | 3 | 5 | 7
      rated: boolean
    }

// Signs `body` with `privateKey`, giving the platform's own signature bytes. The app always uses
// WebCrypto's (webCryptoSign); a test gives another to stand in for a faulty signer.
export type Sign = (privateKey: CryptoKey, body: Uint8Array) => Promise<Uint8Array>

export const webCryptoSign: Sign = async (privateKey, body) =>
  new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, body as BufferSource),
  )

// The points of a commit a pause is given (see append.ts): once the lock is held, once the record
// is signed, once it is checked, and once it is written but before the caller is told.
export type CommitStep = 'locked' | 'signed' | 'checked' | 'written'
export type CommitPause = (step: CommitStep) => Promise<void>

export type CommitOptions = {
  // For tests only; the app passes neither.
  sign?: Sign
  pause?: CommitPause
}

// Why a record was not committed. None of them leaves a record stored.
// - signing-unavailable: no WebCrypto ECDSA P-256, or the key's public half would not export;
// - signing-failed: signing threw, or gave bytes the core will not take as a signature;
// - the device key's reasons (device-key.ts), and append's (append.ts). `refused` here means the
//   record failed its own check: signed by another key, say.
// - draft-refused: the core would not build the draft: a match with no players, rated with an
//   empty side, or too many players to fit in a record.
export type CommitFailure =
  | AppendFailure
  | { ok: false; reason: DeviceKeyFailure | 'signing-failed' | 'draft-refused' }

// `id` is the record id in lower-case hex.
export type CommitResult = { ok: true; outcome: AppendOutcome; id: string } | CommitFailure

// Signs `draft` with this device's key and saves it in the journal. Returns once the record is on
// disk. Never throws.
export async function commit(draft: Draft, options: CommitOptions = {}): Promise<CommitResult> {
  const environment = deviceEnvironment()
  if (environment === undefined) return { ok: false, reason: 'no-environment' }
  if (globalThis.crypto?.subtle === undefined) return { ok: false, reason: 'signing-unavailable' }
  if (globalThis.indexedDB === undefined) return { ok: false, reason: 'storage-unavailable' }
  if (globalThis.navigator?.locks === undefined) return { ok: false, reason: 'locks-unavailable' }

  let core: Core
  try {
    core = await loadCore()
  } catch {
    return { ok: false, reason: 'core-unavailable' }
  }
  try {
    return await navigator.locks.request(appendLock, async () => {
      await options.pause?.('locked')
      const key = await keptOrMade()
      if (!key.ok) return { ok: false, reason: key.reason }
      return commitWithKey(core, environment, key.pair, draft, options)
    })
  } catch {
    // The lock request itself was refused, or a pause stopped the commit.
    return { ok: false, reason: 'storage-unavailable' }
  }
}

// The body of `draft`, with the device clock as its display-only clock reading. Throws for a draft
// the core refuses.
function build(
  core: Core,
  draft: Draft,
  signer: Uint8Array,
  environment: number,
  random: Uint8Array,
): Uint8Array {
  switch (draft.kind) {
    case 'hello':
      return core.hello_body(signer, environment, random, Date.now())
    case 'match':
      return core.match_body(
        signer,
        environment,
        random,
        Date.now(),
        draft.sides,
        draft.bestOf,
        draft.rated,
      )
  }
}

// Steps 2 to 6, for a caller that holds the append lock and has the device key. Throws only what
// a pause throws.
export async function commitWithKey(
  core: Core,
  environment: number,
  pair: DeviceKeyPair,
  draft: Draft,
  options: CommitOptions = {},
): Promise<CommitResult> {
  let signer: Uint8Array
  try {
    // The public half of a WebCrypto key is always exportable, whatever the private half is.
    signer = core.compress_public_key(
      new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
    )
  } catch {
    return { ok: false, reason: 'signing-unavailable' }
  }
  const random = crypto.getRandomValues(new Uint8Array(8))
  let body: Uint8Array
  try {
    body = build(core, draft, signer, environment, random)
  } catch {
    return { ok: false, reason: 'draft-refused' }
  }
  let signature: Uint8Array
  try {
    const signed = await (options.sign ?? webCryptoSign)(pair.privateKey, body)
    signature = core.stored_signature(signed)
  } catch {
    return { ok: false, reason: 'signing-failed' }
  }
  await options.pause?.('signed')
  // append's own pause at 'locked' has passed already: this commit took the lock above.
  const pause = options.pause
  return appendInsideLock(
    core,
    { body, signature },
    environment,
    pause && ((step) => (step === 'locked' ? Promise.resolve() : pause(step))),
  )
}
