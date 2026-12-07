import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCore } from '../core/load-core.ts'
import { appendLock } from '../device/locks.ts'
import { commit, webCryptoSign, type CommitStep, type Sign } from './commit.ts'
import { readJournal } from './journal-reader.ts'
import {
  deviceSigner,
  halfN,
  keyCount,
  n,
  opensslVerifies,
  readDeviceKey,
  sOf,
  withHighS,
} from './test-signing.ts'

// Signing a hello with the device key and saving it (commit.ts), with real WebCrypto, real Web
// Locks and an in-memory IndexedDB. What is expected comes from OpenSSL (Node's crypto), BigInt
// arithmetic on the published group order, the core's real record check, and raw reads of
// IndexedDB; never from the code under test.

const environment = 3

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function commitHello(options: Parameters<typeof commit>[1] = {}) {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
  return commit({ kind: 'hello' }, options)
}

// Each behaviour is tried on 25 new devices.
const devices = Array.from({ length: 25 }, (_, i) => i + 1)

// The only entry of the journal, once one hello is committed.
async function onlyEntry() {
  const journal = await readJournal()
  if (journal.length !== 1) throw new Error(`the journal holds ${journal.length} entries`)
  return journal[0]!
}

describe('committing a hello on a new device', () => {
  it.each(devices)('reports it saved (device %i)', async () => {
    expect(await commitHello()).toMatchObject({ ok: true, outcome: 'saved' })
  })

  it.each(devices)('reports the id of the entry it stored (device %i)', async () => {
    const result = await commitHello()
    expect(result.ok && result.id).toBe((await onlyEntry()).id)
  })

  it.each(devices)('stores it held (device %i)', async () => {
    await commitHello()
    expect((await onlyEntry()).state).toEqual({ state: 'held' })
  })

  it.each(devices)('makes the device key (device %i)', async () => {
    await commitHello()
    expect(await keyCount()).toBe(1)
  })

  it.each(devices)('stores a signature OpenSSL takes for the device key (device %i)', async () => {
    await commitHello()
    const entry = await onlyEntry()
    const pair = await readDeviceKey()
    expect(await opensslVerifies(pair!.publicKey, entry.body, entry.signature)).toBe(true)
  })

  it.each(devices)('stores a signature with a low s (device %i)', async () => {
    await commitHello()
    expect(sOf((await onlyEntry()).signature) <= halfN).toBe(true)
  })

  it.each(devices)('stores what the core reads as a hello (device %i)', async () => {
    await commitHello()
    const entry = await onlyEntry()
    const core = await loadCore()
    expect(core.check_record(entry.body, entry.signature, environment, []).kindNumber).toBe(1n)
  })

  it.each(devices)('stores what passes the core\'s check (device %i)', async () => {
    await commitHello()
    const entry = await onlyEntry()
    const core = await loadCore()
    expect(core.check_record(entry.body, entry.signature, environment, []).check.check).toBe('passed')
  })

  it.each(devices)('stores what the core reads as signed by the device key (device %i)', async () => {
    await commitHello()
    const entry = await onlyEntry()
    const core = await loadCore()
    const check = core.check_record(entry.body, entry.signature, environment, []).check
    expect([...('signer' in check && check.signer ? check.signer.key : [])]).toEqual([
      ...(await deviceSigner()),
    ])
  })

  it.each(devices)('stores what the core refuses in another environment (device %i)', async () => {
    await commitHello()
    const entry = await onlyEntry()
    const core = await loadCore()
    expect(core.check_record(entry.body, entry.signature, environment + 1, []).failure).toBe(
      `made for environment ${environment}`,
    )
  })
})

describe('committing the same draft twice', () => {
  it.each(devices)('makes two records (device %i)', async () => {
    await commitHello()
    await commitHello()
    expect(await readJournal()).toHaveLength(2)
  })

  it.each(devices)('gives them two ids (device %i)', async () => {
    const first = await commitHello()
    const second = await commitHello()
    expect(second.ok && second.id).not.toBe(first.ok && first.id)
  })

  it.each(devices)('uses one device key for both (device %i)', async () => {
    await commitHello()
    await commitHello()
    expect(await keyCount()).toBe(1)
  })
})

// A signer that gives a high s: the real signature, with s made the high one of s and n - s.
const highSigner: Sign = async (key, body) => withHighS(await webCryptoSign(key, body))

describe('a signer that gives a high s', () => {
  it.each(devices)('still saves the hello (device %i)', async () => {
    expect(await commitHello({ sign: highSigner })).toMatchObject({ ok: true, outcome: 'saved' })
  })

  it.each(devices)('has it stored with n - s (device %i)', async () => {
    let given: Uint8Array = new Uint8Array()
    await commitHello({
      sign: async (key, body) => {
        given = await highSigner(key, body)
        return given
      },
    })
    expect(sOf((await onlyEntry()).signature)).toBe(n - sOf(given))
  })

  it.each(devices)('has it stored with the same r (device %i)', async () => {
    let given: Uint8Array = new Uint8Array()
    await commitHello({
      sign: async (key, body) => {
        given = await highSigner(key, body)
        return given
      },
    })
    expect([...(await onlyEntry()).signature.slice(0, 32)]).toEqual([...given.slice(0, 32)])
  })

  it.each(devices)('has it stored as a signature OpenSSL takes (device %i)', async () => {
    await commitHello({ sign: highSigner })
    const entry = await onlyEntry()
    const pair = await readDeviceKey()
    expect(await opensslVerifies(pair!.publicKey, entry.body, entry.signature)).toBe(true)
  })
})

// Faults in the signer (design 4.5, "Self-check under fault"): each must give an error and store
// nothing.
const otherKey = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
const faults: [string, (i: number) => Sign, string][] = [
  [
    'a signature in another format (ASN.1 DER, 70 to 72 bytes)',
    () => async (key, body) => {
      const signature = await webCryptoSign(key, body)
      // SEQUENCE { INTEGER r, INTEGER s }, with a leading zero byte where the top bit is set.
      const integer = (value: Uint8Array) => {
        const padded = value[0]! & 0x80 ? [0, ...value] : [...value]
        return [0x02, padded.length, ...padded]
      }
      const content = [...integer(signature.slice(0, 32)), ...integer(signature.slice(32))]
      return Uint8Array.from([0x30, content.length, ...content])
    },
    'signing-failed',
  ],
  [
    'a signature cut short',
    (i) => async (key, body) => (await webCryptoSign(key, body)).slice(0, i % 64),
    'signing-failed',
  ],
  [
    'a signature by another key',
    () => async (_key, body) => webCryptoSign((await otherKey()).privateKey, body),
    'refused',
  ],
  [
    'a signer that throws',
    () => async () => {
      throw new DOMException('the key is gone', 'OperationError')
    },
    'signing-failed',
  ],
  [
    'a signature with r of zero',
    () => async (key, body) => {
      const signature = await webCryptoSign(key, body)
      signature.fill(0, 0, 32)
      return signature
    },
    'signing-failed',
  ],
]

describe.each(faults)('a signer giving %s', (_fault, signer, reason) => {
  it.each(devices)('gives an error (device %i)', async (i) => {
    expect(await commitHello({ sign: signer(i) })).toMatchObject({ ok: false, reason })
  })

  it.each(devices)('stores nothing (device %i)', async (i) => {
    await commitHello({ sign: signer(i) })
    expect(await readJournal()).toEqual([])
  })
})

// A commit stopped dead at a step, as a tab killed there.
function killedAt(step: CommitStep) {
  return {
    pause: (at: CommitStep) =>
      at === step ? Promise.reject(new Error('killed')) : Promise.resolve(),
  }
}

describe('a commit killed after signing', () => {
  it.each(devices)('is not reported saved (device %i)', async () => {
    expect((await commitHello(killedAt('signed'))).ok).toBe(false)
  })

  it.each(devices)('stores nothing (device %i)', async () => {
    await commitHello(killedAt('signed'))
    expect(await readJournal()).toEqual([])
  })

  it.each(devices)('leaves the device key kept (device %i)', async () => {
    await commitHello(killedAt('signed'))
    expect(await keyCount()).toBe(1)
  })
})

describe('a commit killed after writing, before it is told', () => {
  it.each(devices)('is not reported saved (device %i)', async () => {
    expect((await commitHello(killedAt('written'))).ok).toBe(false)
  })

  it.each(devices)('leaves the whole record stored (device %i)', async () => {
    let signed: Uint8Array = new Uint8Array()
    await commitHello({
      ...killedAt('written'),
      sign: async (key, body) => {
        signed = await webCryptoSign(key, body)
        return signed
      },
    })
    const entry = await onlyEntry()
    const pair = await readDeviceKey()
    expect(await opensslVerifies(pair!.publicKey, entry.body, entry.signature)).toBe(true)
  })
})

describe('many contexts committing at once on a new device', () => {
  it.each(Array.from({ length: 20 }, (_, i) => i + 2))(
    'end with exactly one device key, %i at once',
    async (count) => {
      await Promise.all(Array.from({ length: count }, () => commitHello()))
      expect(await keyCount()).toBe(1)
    },
  )

  it.each(Array.from({ length: 20 }, (_, i) => i + 2))(
    'save every one of their records, %i at once',
    async (count) => {
      const results = await Promise.all(Array.from({ length: count }, () => commitHello()))
      const ids = results.map((result) => (result.ok ? result.id : result.reason))
      expect((await readJournal()).map((entry) => entry.id).sort()).toEqual(ids.sort())
    },
  )
})

describe('committing without what it needs', () => {
  it.each(devices)('reports no environment for a build without one (device %i)', async () => {
    vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', '')
    expect(await commit({ kind: 'hello' })).toEqual({ ok: false, reason: 'no-environment' })
  })

  it.each(devices)('reports the core unavailable when it does not load (device %i)', async () => {
    vi.mocked(loadCore).mockRejectedValueOnce(new Error('no wasm'))
    expect(await commitHello()).toEqual({ ok: false, reason: 'core-unavailable' })
  })

  it.each(devices)('reports no locks in a browser without Web Locks (device %i)', async () => {
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined as unknown as LockManager)
    expect(await commitHello()).toEqual({ ok: false, reason: 'locks-unavailable' })
  })
})

// The body is the core's hello for this device's key, this build's environment, the random value
// crypto.getRandomValues gave and the device clock. Both are set here, so the expected body comes
// from the core's real builder and owes nothing to the code under test.
describe('the body of a committed hello', () => {
  it.each(devices)('is built from the key, the random value and the clock (device %i)', async (i) => {
    const random = Uint8Array.from({ length: 8 }, (_, j) => (i * 31 + j * 7) & 0xff)
    const clock = 1_700_000_000_000 + i * 86_400_123
    const original = crypto.getRandomValues.bind(crypto)
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array && array.length === 8) {
        array.set(random)
        return array
      }
      return original(array as never) as T
    })
    vi.spyOn(Date, 'now').mockReturnValue(clock)
    await commitHello()
    const core = await loadCore()
    const expected = core.hello_body(await deviceSigner(), environment, random, clock)
    expect([...(await onlyEntry()).body]).toEqual([...expected])
  })
})

// Every step of a commit, from taking the lock to being told, happens while it holds the append
// lock. Each step is held in turn, and the lock must be held there.
const commitSteps: CommitStep[] = ['locked', 'signed', 'checked', 'written']

describe.each(commitSteps)('a commit stopped once %s', (step) => {
  it.each(devices)('holds the append lock there (device %i)', async () => {
    let at: CommitStep | undefined
    let go = () => {}
    const committing = commitHello({
      pause: (reached) => {
        at = reached
        return new Promise<void>((resolve) => {
          go = resolve
        })
      },
    })
    let settled = false
    void committing.finally(() => {
      settled = true
    })
    for (const s of commitSteps) {
      while (at !== s && !settled) await new Promise((resolve) => setTimeout(resolve, 0))
      if (s === step) break
      at = undefined
      go()
    }
    const held = ((await navigator.locks.query()).held ?? []).some((l) => l.name === appendLock)
    while (!settled) {
      if (at !== undefined) {
        at = undefined
        go()
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(held).toBe(true)
  })
})
