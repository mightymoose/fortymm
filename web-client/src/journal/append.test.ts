import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCore, type SignedRecord } from '../core/load-core.ts'
import { appendLock } from '../device/locks.ts'
import { append, type AppendResult, type SaveStep } from './append.ts'
import { readJournal } from './journal-reader.ts'
import { goodOfKind, goodRecords, refusedRecords, spread, type TestRecord } from './test-records.ts'

// Saving a record (append.ts) with real signed records (test-records.ts), real Web Locks and an
// in-memory IndexedDB. Every expected value comes from the case files or the test itself.

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

// Saves `r` as a build for the environment it was made for.
function save(r: TestRecord): Promise<AppendResult> {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(r.environment))
  return append(r.record)
}

const kinds = ['score', 'request', 'grant', 'player', 'other', 'unknown'] as const
// 20 good records of each kind, or every one there is.
const eachKind = kinds.flatMap((kind) => spread(goodOfKind(kind), 20))
const some = spread(goodRecords, 25)
// Pairs of two different good records.
const pairs = some.map((r, i) => [r, some[(i + 1) % some.length]] as const)

// The largest group of good records made for one environment, so many can be saved by one build.
const oneEnvironment: TestRecord[] = (() => {
  const groups = new Map<number, TestRecord[]>()
  for (const r of goodRecords) groups.set(r.environment, [...(groups.get(r.environment) ?? []), r])
  return [...groups.values()].sort((a, b) => b.length - a.length)[0]
})()

describe('saving a record the journal does not hold', () => {
  it.each(eachKind.map((r) => [r.name, r] as const))('reports %s saved', async (_name, r) => {
    expect(await save(r)).toEqual({ ok: true, outcome: 'saved', id: r.id })
  })

  it.each(eachKind.map((r) => [r.name, r] as const))(
    'stores %s as held, with its bytes and kind',
    async (_name, r) => {
      await save(r)
      expect(await readJournal()).toEqual([
        {
          id: r.id,
          order: 1,
          body: r.record.body,
          signature: r.record.signature,
          kind: r.kind,
          state: { state: 'held' },
        },
      ])
    },
  )

  it.each(pairs.map(([a, b]) => [a.name, b.name, a, b] as const))(
    'puts %s and then %s in the journal in that order',
    async (_a, _b, a, b) => {
      await save(a)
      await save(b)
      expect((await readJournal()).map((e) => [e.id, e.order])).toEqual([
        [a.id, 1],
        [b.id, 2],
      ])
    },
  )
})

describe('saving a record the journal already holds', () => {
  it.each(some.map((r) => [r.name, r] as const))('reports %s already held', async (_name, r) => {
    await save(r)
    expect(await save(r)).toEqual({ ok: true, outcome: 'already-held', id: r.id })
  })

  it.each(pairs.map(([a, b]) => [a.name, b.name, a, b] as const))(
    'leaves the journal unchanged when %s is saved again after %s',
    async (_a, _b, a, b) => {
      await save(a)
      await save(b)
      const before = await readJournal()
      await save(a)
      expect(await readJournal()).toEqual(before)
    },
  )
})

describe.each(Object.entries(refusedRecords))('a record with %s', (_why, records) => {
  const cases = spread(records, 20).map((r) => [r.name, r] as const)

  it.each(cases)('is refused: %s', async (_name, r) => {
    expect(await save(r)).toMatchObject({ ok: false, reason: 'refused' })
  })

  it.each(cases)('is not stored: %s', async (_name, r) => {
    await save(r)
    expect(await readJournal()).toEqual([])
  })
})

describe('a build with no environment number', () => {
  it.each(['', 'three', '-3', '3.0', ' 3', '3 ', '+3', '0x3', '3e0', '1_000', 'NaN', 'Infinity', '-0', '٣', '3\n', 'true', 'null', 'undefined', '9007199254740992', '3,0'])('saves nothing with %j', async (value) => {
    vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', value)
    expect(await append(goodRecords[0].record)).toEqual({ ok: false, reason: 'no-environment' })
  })
})

// Success must wait for the write's transaction to complete, not for the add request to succeed.
// This holds back the `complete` event the code under test listens for, while the transaction
// itself completes: append must not resolve until the test lets the event through.
function holdCompletes() {
  const held: (() => void)[] = []
  const completed: boolean[] = []
  const original = IDBDatabase.prototype.transaction
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args: Parameters<IDBDatabase['transaction']>
  ) {
    const transaction = original.apply(this, args)
    if (args[1] !== 'readwrite') return transaction
    const index = completed.push(false) - 1
    transaction.addEventListener('complete', () => {
      completed[index] = true
    })
    return new Proxy(transaction, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
      set(target, property, value) {
        if (property !== 'oncomplete') return Reflect.set(target, property, value, target)
        target.oncomplete = (event) => {
          held.push(() => (value as (event: Event) => void).call(target, event))
        }
        return true
      },
    })
  })
  return {
    completed: () => completed.length > 0 && completed.every(Boolean),
    release: () => held.splice(0).forEach((let_through) => let_through()),
  }
}

// Waits a task at a time until `done` is true.
async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('reporting success', () => {
  it.each(some.map((r) => [r.name, r] as const))(
    'waits for the write to complete, for %s',
    async (_name, r) => {
      const completes = holdCompletes()
      let settled = false
      const saving = save(r).finally(() => {
        settled = true
      })
      await until(completes.completed)
      await new Promise((resolve) => setTimeout(resolve, 0))
      const settledBeforeComplete = settled
      completes.release()
      await saving
      expect(settledBeforeComplete).toBe(false)
    },
  )
})

// The write's transaction aborts after the entry was added: nothing is on disk, so nothing may be
// reported saved.
function abortWrites(error?: DOMException) {
  const original = IDBObjectStore.prototype.add
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
    this: IDBObjectStore,
    ...args: Parameters<IDBObjectStore['add']>
  ) {
    const request = original.apply(this, args)
    // Only the journal's own write: opening the database adds its first meta values too.
    if (this.name !== 'records') return request
    if (error !== undefined) {
      Object.defineProperty(this.transaction, 'error', { get: () => error, set: () => {} })
    }
    this.transaction.abort()
    return request
  })
}

describe('a write that aborts', () => {
  const cases = some.map((r) => [r.name, r] as const)

  it.each(cases)('is reported failed for %s', async (_name, r) => {
    abortWrites()
    expect(await save(r)).toEqual({ ok: false, reason: 'write-failed' })
  })

  it.each(cases)('is reported as storage full when the browser is out of space, for %s', async (_name, r) => {
    abortWrites(new DOMException('No space left', 'QuotaExceededError'))
    expect(await save(r)).toEqual({ ok: false, reason: 'storage-full' })
  })

  it.each(cases)('stores nothing for %s', async (_name, r) => {
    abortWrites()
    await save(r)
    expect(await readJournal()).toEqual([])
  })
})

// The write's own request fails (here: the entry is added twice, so the second add fails with a
// constraint error). Its error reaches the transaction before the transaction aborts.
function failWriteRequests() {
  const original = IDBObjectStore.prototype.add
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
    this: IDBObjectStore,
    ...args: Parameters<IDBObjectStore['add']>
  ) {
    if (this.name === 'records') original.apply(this, args)
    return original.apply(this, args)
  })
}

describe('a write whose request fails', () => {
  const cases = some.map((r) => [r.name, r] as const)

  it.each(cases)('is reported failed for %s', async (_name, r) => {
    failWriteRequests()
    expect(await save(r)).toEqual({ ok: false, reason: 'write-failed' })
  })

  it.each(cases)('stores nothing for %s', async (_name, r) => {
    failWriteRequests()
    await save(r)
    expect(await readJournal()).toEqual([])
  })
})

describe('the append lock', () => {
  it.each(some.map((r) => [r.name, r] as const))(
    'keeps a save of %s waiting while another context holds it',
    async (_name, r) => {
      let release = () => {}
      const holding = new Promise<void>((resolve) => {
        release = resolve
      })
      let held = false
      void navigator.locks.request(appendLock, () => {
        held = true
        return holding
      })
      await until(() => held)
      let settled = false
      const saving = save(r).finally(() => {
        settled = true
      })
      const waiting = async () =>
        ((await navigator.locks.query()).pending ?? []).some((lock) => lock.name === appendLock)
      let seenWaiting = false
      while (!settled && !seenWaiting) {
        seenWaiting = await waiting()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      release()
      await saving
      expect(seenWaiting).toBe(true)
    },
  )
})

// Many contexts saving at once, each a stream of saves from an overlapping set of records.
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('many contexts saving at once', () => {
  const seeds = Array.from({ length: 20 }, (_, i) => i + 1)

  it.each(seeds)('end with exactly the union of what they saved, seed %i', async (seed) => {
    const random = seeded(seed)
    const pool = spread(oneEnvironment, 20)
    vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(pool[0].environment))
    const contexts: SignedRecord[][] = Array.from({ length: 5 }, () =>
      Array.from({ length: 8 }, () => pool[Math.floor(random() * pool.length)].record),
    )
    const saved = contexts.flat()
    await Promise.all(
      contexts.map(async (records) => {
        for (const record of records) await append(record)
      }),
    )
    const expected = [...new Set(saved.map((record) => pool.find((r) => r.record === record)!.id))]
    expect((await readJournal()).map((entry) => entry.id).sort()).toEqual(expected.sort())
  })
})

// Stops a save at each of its pause points, for the tests below.
function pausing() {
  let at: SaveStep | undefined
  let go = () => {}
  const pause = (step: SaveStep) => {
    at = step
    return new Promise<void>((resolve) => {
      go = resolve
    })
  }
  return {
    pause,
    at: () => at,
    goOn: () => {
      at = undefined
      go()
    },
  }
}

const steps: SaveStep[] = ['locked', 'checked', 'written']

describe.each(steps)('a save stopped once %s', (step) => {
  it.each(some.map((r) => [r.name, r] as const))(
    'holds the append lock there, for %s',
    async (_name, r) => {
      vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(r.environment))
      const p = pausing()
      const saving = append(r.record, p.pause)
      for (const s of steps) {
        await until(() => p.at() === s)
        if (s === step) break
        p.goOn()
      }
      const held = ((await navigator.locks.query()).held ?? []).some((l) => l.name === appendLock)
      let settled = false
      void saving.finally(() => {
        settled = true
      })
      while (!settled) {
        if (p.at() !== undefined) p.goOn()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      expect(held).toBe(true)
    },
  )
})

describe('the write transaction', () => {
  it.each(some.map((r) => [r.name, r] as const))(
    'asks for strict durability, for %s',
    async (_name, r) => {
      const options: unknown[] = []
      const original = IDBDatabase.prototype.transaction
      vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        if (args[1] === 'readwrite') options.push(args[2])
        return original.apply(this, args)
      })
      await save(r)
      expect(options).toEqual([{ durability: 'strict' }])
    },
  )
})

describe('a build whose core does not load', () => {
  it.each(some.map((r) => [r.name, r] as const))('saves nothing of %s', async (_name, r) => {
    vi.mocked(loadCore).mockRejectedValueOnce(new Error('no wasm'))
    expect(await save(r)).toEqual({ ok: false, reason: 'core-unavailable' })
  })
})

describe('a browser with no Web Locks', () => {
  it.each(some.map((r) => [r.name, r] as const))('saves nothing of %s', async (_name, r) => {
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined as unknown as LockManager)
    expect(await save(r)).toEqual({ ok: false, reason: 'locks-unavailable' })
  })
})

describe('a browser with no IndexedDB', () => {
  it.each(some.map((r) => [r.name, r] as const))('saves nothing of %s', async (_name, r) => {
    vi.stubGlobal('indexedDB', undefined)
    const result = await save(r)
    vi.unstubAllGlobals()
    expect(result).toEqual({ ok: false, reason: 'storage-unavailable' })
  })
})

describe('a journal that will not open', () => {
  it.each(some.map((r) => [r.name, r] as const))('saves nothing of %s', async (_name, r) => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('refused', 'SecurityError')
    })
    expect(await save(r)).toEqual({ ok: false, reason: 'storage-unavailable' })
  })
})

// Gives the stored entry for `id` an acknowledged state, straight in IndexedDB, as the sync
// cycle will once it is built (slice 3).
async function acknowledge(id: string, answer: 'holds' | 'applied' | 'refused') {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fortymm-journal')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('records', 'readwrite')
    const store = transaction.objectStore('records')
    const request = store.get(id)
    request.onsuccess = () => {
      const state =
        answer === 'refused'
          ? { state: 'acknowledged', answer: { answer, reason: 0 } }
          : { state: 'acknowledged', answer: { answer } }
      store.put({ ...request.result, state })
    }
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
  })
  database.close()
}

const acknowledgements = ['holds', 'applied', 'refused'] as const

describe('saving again a record the journal holds acknowledged', () => {
  it.each(
    pairs.map(([a, b], i) => [a.name, acknowledgements[i % 3], a, b, acknowledgements[i % 3]] as const),
  )('leaves %s, acknowledged %s, as it is', async (_a, _answer, a, b, answer) => {
    await save(a)
    await save(b)
    await acknowledge(a.id, answer)
    const before = await readJournal()
    await save(a)
    expect(await readJournal()).toEqual(before)
  })

  it.each(pairs.map(([a, b]) => [a.name, a, b] as const))(
    'puts a new record after %s, acknowledged, in place 3',
    async (_a, a, b) => {
      await save(a)
      await save(b)
      await acknowledge(a.id, 'holds')
      const c = goodRecords.find((r) => r.id !== a.id && r.id !== b.id)!
      await save(c)
      expect((await readJournal()).map((e) => [e.id, e.order, e.state.state])).toEqual([
        [a.id, 1, 'acknowledged'],
        [b.id, 2, 'held'],
        [c.id, 3, 'held'],
      ])
    },
  )
})

describe('saving a new record after an acknowledged last entry', () => {
  it.each(pairs.map(([a, b], i) => [a.name, acknowledgements[i % 3], a, b, acknowledgements[i % 3]] as const))(
    'stores it held, after %s acknowledged %s',
    async (_a, _answer, a, b, answer) => {
      await save(a)
      await acknowledge(a.id, answer)
      await save(b)
      expect((await readJournal()).at(-1)!.state).toEqual({ state: 'held' })
    },
  )
})
