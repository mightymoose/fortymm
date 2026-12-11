import { describe, expect, it, vi } from 'vitest'
import { createSyncRuns } from '../journal/sync-triggers.ts'
import type { SyncResult } from '../journal/sync.ts'
import { syncLock } from './locks.ts'
import { brokenLocks, FakeDevice, settle } from './sync-activity-fakes.ts'
import { createSyncActivity, runLockPrefix, type SyncActivityOptions } from './sync-activity.ts'

// A page of `device`, named `client`.
function pageOf(device: FakeDevice, client: string) {
  return createSyncActivity({ openChannel: () => device.channel(client), locks: device.locks(client) })
}

// A page of a device of its own, that follows other tabs.
function onePage() {
  const page = pageOf(new FakeDevice(), 'a')
  page.subscribe(() => {})
  return page
}

describe('sync activity', () => {
  it('is not syncing at first', () => {
    expect(onePage().isSyncing()).toBe(false)
  })

  it('is syncing while a run is going', () => {
    const page = onePage()
    page.setRunning(true)
    expect(page.isSyncing()).toBe(true)
  })

  it('is not syncing once the run has ended', () => {
    const page = onePage()
    page.setRunning(true)
    page.setRunning(false)
    expect(page.isSyncing()).toBe(false)
  })

  it('tells its listeners when a run starts', () => {
    const page = onePage()
    const listener = vi.fn()
    page.subscribe(listener)
    page.setRunning(true)
    expect(listener).toHaveBeenCalledOnce()
  })

  it('stops telling a listener once it unsubscribes', () => {
    const page = onePage()
    const listener = vi.fn()
    page.subscribe(listener)()
    page.setRunning(true)
    expect(listener).not.toHaveBeenCalled()
  })

  // Temporary, with dev-syncing.ts.
  describe('pretend, on the dev server', () => {
    it('is syncing while it pretends', () => {
      const page = onePage()
      page.setPretend(true)
      expect(page.isSyncing()).toBe(true)
    })

    it('leaves a real run syncing when it stops pretending', () => {
      const page = onePage()
      page.setRunning(true)
      page.setPretend(true)
      page.setPretend(false)
      expect(page.isSyncing()).toBe(true)
    })

    it('goes on pretending when a real run ends', () => {
      const page = onePage()
      page.setPretend(true)
      page.setRunning(true)
      page.setRunning(false)
      expect(page.isSyncing()).toBe(true)
    })

    it('tells other tabs nothing', async () => {
      const device = new FakeDevice()
      const other = pageOf(device, 'b')
      other.subscribe(() => {})
      pageOf(device, 'a').setPretend(true)
      await settle()
      expect(other.isSyncing()).toBe(false)
    })
  })
})

describe("another tab's run", () => {
  // Two pages of one device; `here` follows other tabs.
  function twoPages() {
    const device = new FakeDevice()
    const there = pageOf(device, 'there')
    const here = pageOf(device, 'here')
    here.subscribe(() => {})
    return { device, there, here }
  }

  it('shows here while it goes', async () => {
    const { there, here } = twoPages()
    there.setRunning(true)
    await settle()
    expect(here.isSyncing()).toBe(true)
  })

  it('tells listeners here when it starts', async () => {
    const { there, here } = twoPages()
    const listener = vi.fn()
    here.subscribe(listener)
    there.setRunning(true)
    await settle()
    expect(listener).toHaveBeenCalled()
  })

  it('goes here once it ends', async () => {
    const { there, here } = twoPages()
    there.setRunning(true)
    await settle()
    there.setRunning(false)
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('goes here when its page closes before it ends', async () => {
    const { device, there, here } = twoPages()
    there.setRunning(true)
    await settle()
    device.close('there')
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('shows on a page opened while it goes', async () => {
    const device = new FakeDevice()
    pageOf(device, 'there').setRunning(true)
    await settle()
    const here = pageOf(device, 'here')
    here.subscribe(() => {})
    await settle()
    expect(here.isSyncing()).toBe(true)
  })

  it('goes, on a page opened while it went, once it ends', async () => {
    const device = new FakeDevice()
    const there = pageOf(device, 'there')
    there.setRunning(true)
    await settle()
    const here = pageOf(device, 'here')
    here.subscribe(() => {})
    await settle()
    there.setRunning(false)
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('is not shown on a page that follows no one yet', async () => {
    const device = new FakeDevice()
    const here = pageOf(device, 'here')
    pageOf(device, 'there').setRunning(true)
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('still goes here with no Web Locks, once it says it ended', async () => {
    const device = new FakeDevice()
    const there = createSyncActivity({ openChannel: () => device.channel('there'), locks: undefined })
    const here = createSyncActivity({ openChannel: () => device.channel('here'), locks: undefined })
    here.subscribe(() => {})
    there.setRunning(true)
    await settle()
    there.setRunning(false)
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('ignores a message it does not understand', async () => {
    const { device, here } = twoPages()
    device.say({ syncing: 'yes', lock: `${runLockPrefix}x` })
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('ignores a message that names the sync lock', async () => {
    const { device, here } = twoPages()
    device.say({ syncing: true, lock: syncLock })
    await settle()
    expect(here.isSyncing()).toBe(false)
  })

  it('never asks for the sync lock, even when a message names it', async () => {
    const { device, there } = twoPages()
    device.say({ syncing: true, lock: syncLock })
    there.setRunning(true)
    await settle()
    there.setRunning(false)
    await settle()
    expect(device.requested).not.toContain(syncLock)
  })
})

// A run must never wait on the indicator's lock or channel, nor fail or be held up when either
// fails: createSyncRuns told by a page whose channel or locks are broken.
describe('a run, whatever the indicator does', () => {
  const nothingToSend: SyncResult = { sync: 'nothing-to-send', pull: { pull: 'same-epoch', epoch: 1 } }

  function runsTelling(options: SyncActivityOptions) {
    const activity = createSyncActivity(options)
    activity.subscribe(() => {})
    const counts = { cycles: 0 }
    const runs = createSyncRuns({
      cycle: async () => {
        counts.cycles += 1
        return nothingToSend
      },
      onRunning: (running) => activity.setRunning(running),
    })
    return { runs, counts }
  }

  const quietChannel = () => new FakeDevice().channel('a')
  const broken: [string, SyncActivityOptions][] = [
    ['its lock is never granted', { openChannel: quietChannel, locks: brokenLocks('never-settles') }],
    ['its lock is refused', { openChannel: quietChannel, locks: brokenLocks('rejects') }],
    ['asking for its lock throws', { openChannel: quietChannel, locks: brokenLocks('throws') }],
    ['there are no Web Locks', { openChannel: quietChannel, locks: undefined }],
    [
      'the channel cannot be opened',
      {
        openChannel: () => {
          throw new ReferenceError('BroadcastChannel is not defined')
        },
        locks: new FakeDevice().locks('a'),
      },
    ],
    [
      'saying anything on the channel throws',
      {
        openChannel: () => ({
          postMessage: () => {
            throw new DOMException('closed', 'InvalidStateError')
          },
          addEventListener: () => {},
        }),
        locks: new FakeDevice().locks('a'),
      },
    ],
  ]

  for (const [what, options] of broken) {
    it(`starts its cycle at once when ${what}`, () => {
      const { runs, counts } = runsTelling(options)
      void runs.request()
      expect(counts.cycles).toBe(1)
    })

    it(`ends when ${what}`, async () => {
      const { runs } = runsTelling(options)
      await expect(runs.request()).resolves.toBeUndefined()
    })

    it(`makes the next run when ${what}`, async () => {
      const { runs, counts } = runsTelling(options)
      await runs.request()
      await runs.request()
      expect(counts.cycles).toBe(2)
    })
  }

  it('starts its cycle at once while another tab waits for its run to end', async () => {
    const device = new FakeDevice()
    const watcher = pageOf(device, 'watcher')
    watcher.subscribe(() => {})
    const { runs, counts } = runsTelling({
      openChannel: () => device.channel('a'),
      locks: device.locks('a'),
    })
    await runs.request()
    void runs.request()
    expect(counts.cycles).toBe(2)
  })
})
