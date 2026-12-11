import type { ActivityChannel, ActivityLocks } from './sync-activity.ts'

// For sync-activity's tests: one device's BroadcastChannel and Web Locks, shared by pages, each
// page a client. A page can be closed: its channel goes deaf and dumb, and every lock it holds is
// let go, as the browser does for a closed or crashed tab.

type Waiting = { client: string; grant: () => void }

export class FakeDevice {
  // Every lock name asked for, by any page, in order.
  readonly requested: string[] = []
  private readonly held = new Map<string, string>()
  private readonly queues = new Map<string, Waiting[]>()
  private readonly listeners = new Map<string, ((event: { data: unknown }) => void)[]>()
  private readonly closed = new Set<string>()

  channel(client: string): ActivityChannel {
    return {
      postMessage: (message) => {
        if (this.closed.has(client)) return
        const data = structuredClone(message)
        setTimeout(() => {
          for (const [other, listeners] of this.listeners) {
            if (other === client || this.closed.has(other)) continue
            for (const listener of listeners) listener({ data })
          }
        })
      },
      addEventListener: (_type, listener) => {
        this.listeners.set(client, [...(this.listeners.get(client) ?? []), listener])
      },
    }
  }

  // Says `data` on the channel as a page that is not one of the device's would.
  say(data: unknown) {
    setTimeout(() => {
      for (const [other, listeners] of this.listeners) {
        if (this.closed.has(other)) continue
        for (const listener of listeners) listener({ data })
      }
    })
  }

  locks(client: string): ActivityLocks {
    const request = (name: string, callback: (lock: Lock | null) => unknown) => {
      this.requested.push(name)
      return new Promise((resolve, reject) => {
        const grant = () => {
          this.held.set(name, client)
          Promise.resolve()
            .then(() => callback({ name, mode: 'exclusive' } as Lock))
            .then(
              (result) => {
                this.release(name, client)
                resolve(result)
              },
              (error: unknown) => {
                this.release(name, client)
                reject(error)
              },
            )
        }
        const queue = this.queues.get(name) ?? []
        if (!this.held.has(name) && queue.length === 0) grant()
        else this.queues.set(name, [...queue, { client, grant }])
      })
    }
    return {
      request: request as unknown as LockManager['request'],
      query: async () => ({
        held: [...this.held].map(([name, clientId]) => ({ name, clientId, mode: 'exclusive' as const })),
        pending: [],
      }),
    }
  }

  // Closes the page: it hears and says nothing more, and its locks are let go.
  close(client: string) {
    this.closed.add(client)
    for (const [name, holder] of [...this.held]) if (holder === client) this.release(name, client)
  }

  private release(name: string, client: string) {
    if (this.held.get(name) !== client) return
    this.held.delete(name)
    const [next, ...rest] = this.queues.get(name) ?? []
    this.queues.set(name, rest)
    if (next !== undefined && !this.closed.has(next.client)) next.grant()
  }
}

// Locks whose every request does `behave` instead of what Web Locks do.
export function brokenLocks(behave: 'never-settles' | 'rejects' | 'throws'): ActivityLocks {
  const request = () => {
    if (behave === 'throws') throw new TypeError('no locks')
    if (behave === 'rejects') return Promise.reject(new DOMException('refused', 'AbortError'))
    return new Promise(() => {})
  }
  return {
    request: request as unknown as LockManager['request'],
    query: () => Promise.reject(new DOMException('refused', 'AbortError')),
  }
}

// Lets timers and promises already queued run, so messages are heard and locks granted.
export async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve))
}
