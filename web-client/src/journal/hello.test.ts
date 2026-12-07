import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCore } from '../core/load-core.ts'
import { appendLock } from '../device/locks.ts'
import { deviceKey } from '../device/device-key.ts'
import { whoami } from '../device/whoami.ts'
import { append } from './append.ts'
import type { CommitStep } from './commit.ts'
import { helloAtLaunch } from './hello.ts'
import { readJournal, type RawEntry } from './journal-reader.ts'
import { goodRecords, spread } from './test-records.ts'
import { deviceSigner, keyCount, readDeviceKey } from './test-signing.ts'

// The hello at landing (hello.ts): one per device, saved in the same hold of the append lock that
// looked for it, and never required. What a stored entry is comes from the core's real record
// check and raw reads of IndexedDB, never from the code under test.

const environment = 3

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function launch(options: Parameters<typeof helloAtLaunch>[0] = {}) {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
  return helloAtLaunch(options)
}

// Each behaviour is tried on 25 new devices, the ones from 6 on with records already in the
// journal: device i starts with the first i - 5 of these, saved before it landed.
const devices = Array.from({ length: 25 }, (_, i) => i + 1)
const earlier = spread(
  goodRecords.filter((r) => r.environment === environment),
  20,
)

async function withEarlierRecords(device: number) {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
  for (const r of earlier.slice(0, Math.max(0, device - 5))) await append(r.record)
}

// The journal's entries the core reads as hellos signed by this device's key.
async function ownHellos(): Promise<RawEntry[]> {
  const core = await loadCore()
  const signer = [...(await deviceSigner())]
  return (await readJournal()).filter((entry) => {
    const report = core.check_record(entry.body, entry.signature, environment, [])
    return (
      report.check.check === 'passed' &&
      report.kindNumber === 1n &&
      [...report.check.signer.key].join() === signer.join()
    )
  })
}

describe('a first launch', () => {
  it.each(devices)('saves a hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    expect((await launch()).hello).toMatchObject({ hello: 'saved' })
  })

  it.each(devices)('leaves one hello by the device key in the journal (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch()
    expect(await ownHellos()).toHaveLength(1)
  })

  it.each(devices)('puts it after the records already there (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch()
    const journal = await readJournal()
    expect(journal.at(-1)!.id).toBe((await ownHellos())[0]!.id)
  })

  it.each(devices)('leaves the records already there as they were (device %i)', async (device) => {
    await withEarlierRecords(device)
    const before = await readJournal()
    await launch()
    expect((await readJournal()).slice(0, -1)).toEqual(before)
  })

  it.each(devices)('makes the device key (device %i)', async (device) => {
    await withEarlierRecords(device)
    expect((await launch()).key).toMatchObject({ ok: true, outcome: 'made' })
  })
})

describe('a second launch', () => {
  it.each(devices)('reports the hello already saved (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch()
    expect((await launch()).hello).toEqual({ hello: 'already-saved' })
  })

  it.each(devices)('saves no second hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch()
    await launch()
    expect(await ownHellos()).toHaveLength(1)
  })

  it.each(devices)('changes nothing in the journal (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch()
    const before = await readJournal()
    await launch()
    expect(await readJournal()).toEqual(before)
  })
})

// Hellos signed by other keys, from the case files.
const othersHellos = await (async () => {
  const core = await loadCore()
  return goodRecords.filter(
    (r) =>
      r.environment === environment &&
      core.check_record(r.record.body, r.record.signature, environment, []).kindNumber === 1n,
  )
})()

describe('a first launch with hellos by other keys in the journal', () => {
  it.each(spread(othersHellos, 20).map((r) => [r.name, r] as const))(
    'still saves its own, after %s',
    async (_name, r) => {
      vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
      await append(r.record)
      await launch()
      expect(await ownHellos()).toHaveLength(1)
    },
  )
})

// A launch stopped dead at a step, as a tab killed there.
function killedAt(step: CommitStep) {
  return {
    pause: (at: CommitStep) =>
      at === step ? Promise.reject(new Error('killed')) : Promise.resolve(),
  }
}

describe('a first launch killed after signing its hello', () => {
  it.each(devices)('leaves no hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch(killedAt('signed'))
    expect(await ownHellos()).toHaveLength(0)
  })

  it.each(devices)('is followed by a launch that saves one (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch(killedAt('signed'))
    await launch()
    expect(await ownHellos()).toHaveLength(1)
  })
})

describe('a first launch killed after writing its hello, before it is told', () => {
  it.each(devices)('is followed by a launch that saves no second (device %i)', async (device) => {
    await withEarlierRecords(device)
    await launch(killedAt('written'))
    await launch()
    expect(await ownHellos()).toHaveLength(1)
  })
})

describe('many tabs landing at once on a new device', () => {
  const counts = Array.from({ length: 20 }, (_, i) => i + 2)

  it.each(counts)('save one hello between them, %i tabs', async (count) => {
    await Promise.all(Array.from({ length: count }, () => launch()))
    expect(await ownHellos()).toHaveLength(1)
  })

  it.each(counts)('make one key between them, %i tabs', async (count) => {
    await Promise.all(Array.from({ length: count }, () => launch()))
    expect(await keyCount()).toBe(1)
  })
})

// Looking for a hello and committing one happen in one hold of the lock: a launch that lands while
// another holds the lock must not look until it has the lock, and then finds the other's hello.
describe('a launch while another launch holds the append lock', () => {
  it.each(devices)('saves no second hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    let letGo = () => {}
    let holding = false
    const first = launch({
      pause: (step) => {
        if (step !== 'locked') return Promise.resolve()
        holding = true
        return new Promise<void>((resolve) => {
          letGo = resolve
        })
      },
    })
    while (!holding) await new Promise((resolve) => setTimeout(resolve, 0))
    let settled = false
    const second = launch().finally(() => {
      settled = true
    })
    // Until the second launch waits for the lock (or has finished, if it did not wait).
    while (!settled) {
      const pending = (await navigator.locks.query()).pending ?? []
      if (pending.some((lock) => lock.name === appendLock)) break
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    letGo()
    await Promise.all([first, second])
    expect(await ownHellos()).toHaveLength(1)
  })
})

// A hello is never required: when it cannot be saved, the key is still made and the username
// still shows.
function storageFull() {
  const original = IDBObjectStore.prototype.add
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
    this: IDBObjectStore,
    ...args: Parameters<IDBObjectStore['add']>
  ) {
    const request = original.apply(this, args)
    if (this.name === 'records') {
      const full = new DOMException('No space left', 'QuotaExceededError')
      Object.defineProperty(this.transaction, 'error', { get: () => full, set: () => {} })
      this.transaction.abort()
    }
    return request
  })
}

const failures: [string, () => void, string][] = [
  ['a full disk', storageFull, 'storage-full'],
  ['no core', () => vi.mocked(loadCore).mockRejectedValueOnce(new Error('no wasm')), 'core-unavailable'],
  ['no environment number', () => vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', ''), 'no-environment'],
]

describe.each(failures)('a first launch with %s', (_why, fail, reason) => {
  // The failure is set after the earlier records are saved, just before landing.
  async function launchFailing(device: number) {
    await withEarlierRecords(device)
    vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
    fail()
    return helloAtLaunch()
  }

  it.each(devices)('reports why there is no hello (device %i)', async (device) => {
    expect((await launchFailing(device)).hello).toEqual({ hello: 'failed', reason })
  })

  it.each(devices)('still makes the device key (device %i)', async (device) => {
    await launchFailing(device)
    expect(await keyCount()).toBe(1)
  })

  // The username of the key this launch kept, worked out with the core's own functions: reading
  // the key first fails the test if the launch kept none (whoami would make one itself).
  it.each(devices)('still shows the username of the key it made (device %i)', async (device) => {
    await launchFailing(device)
    vi.restoreAllMocks()
    const signer = await deviceSigner()
    const core = await loadCore()
    const who = await whoami()
    expect(who.ok && who.identity.username).toBe(core.username(core.own_player_id(signer), 4))
  })

  it.each(devices)('is followed, once it is fixed, by a launch that saves one (device %i)', async (device) => {
    await launchFailing(device)
    vi.restoreAllMocks()
    await launch()
    expect(await ownHellos()).toHaveLength(1)
  })
})

// With no Web Locks there is no key, so no hello and no username: the key is made only inside the
// append lock, so that two tabs cannot each make one.
describe('a first launch with no Web Locks', () => {
  function noLocks() {
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined as unknown as LockManager)
  }

  it.each(devices)('makes no key, so no two tabs make two (device %i)', async () => {
    noLocks()
    expect(await launch()).toEqual({ key: { ok: false, reason: 'locks-unavailable' } })
  })

  it.each(devices)('leaves no key kept (device %i)', async () => {
    noLocks()
    await launch()
    expect(await keyCount()).toBe(0)
  })

  it.each(devices)('shows no username (device %i)', async () => {
    noLocks()
    await launch()
    expect(await whoami()).toEqual({ ok: false, reason: 'locks-unavailable' })
  })
})

// A journal that cannot be opened when the launch looks in it (the first time it is opened after
// this is called; later opens work): there is no telling whether it holds a hello, so none is
// saved.
function journalWillNotOpen() {
  const open = indexedDB.open.bind(indexedDB)
  let refused = false
  vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
    if (name === 'fortymm-journal' && !refused) {
      refused = true
      throw new DOMException('refused', 'UnknownError')
    }
    return open(name, version)
  })
}

describe('a launch with a journal that will not open', () => {
  it.each(devices)('reports why there is no hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    journalWillNotOpen()
    expect((await launch()).hello).toEqual({ hello: 'failed', reason: 'storage-unavailable' })
  })

  it.each(devices)('saves no hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    journalWillNotOpen()
    await launch()
    vi.restoreAllMocks()
    expect(await ownHellos()).toHaveLength(0)
  })

  it.each(devices)('still keeps the device key (device %i)', async (device) => {
    await withEarlierRecords(device)
    journalWillNotOpen()
    await launch()
    expect(await keyCount()).toBe(1)
  })
})

// A record of another kind signed by this device's key: a `player` record (kind 2, no fields of
// its own, core/FORMAT.md section 4), made from a hello body by the core with its kind changed,
// signed with the device key. The core's check must read it as kind 2 and passed, or the test
// stops before it starts.
async function savePlayerRecordByDeviceKey() {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
  const key = await deviceKey()
  if (!key.ok) throw new Error(`no device key: ${key.reason}`)
  const pair = (await readDeviceKey())!
  const core = await loadCore()
  const body = core.hello_body(
    await deviceSigner(),
    environment,
    crypto.getRandomValues(new Uint8Array(8)),
    Date.now(),
  )
  // The map's header, then key 0 (format version 1), then key 1 (kind 1).
  if (body[1] !== 0x00 || body[3] !== 0x01 || body[4] !== 0x01) throw new Error('unexpected body')
  body[4] = 0x02
  const signature = core.stored_signature(
    new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, body as BufferSource),
    ),
  )
  const report = core.check_record(body, signature, environment, [])
  if (report.check.check !== 'passed' || report.kindNumber !== 2n) throw new Error('not a player record')
  const saved = await append({ body, signature })
  if (!saved.ok) throw new Error(`not saved: ${saved.reason}`)
}

describe('a first launch with a record of another kind by the device key in the journal', () => {
  it.each(devices)('saves a hello (device %i)', async (device) => {
    await withEarlierRecords(device)
    await savePlayerRecordByDeviceKey()
    expect((await launch()).hello).toMatchObject({ hello: 'saved' })
  })

  it.each(devices)('leaves one hello by the device key in the journal (device %i)', async (device) => {
    await withEarlierRecords(device)
    await savePlayerRecordByDeviceKey()
    await launch()
    expect(await ownHellos()).toHaveLength(1)
  })
})
