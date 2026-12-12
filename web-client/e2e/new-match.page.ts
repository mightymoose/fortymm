import type { Locator, Page } from '@playwright/test'

// The New match page (/matches/new), and the match it saves as the journal holds it.

// The journal's database and store, as in src/journal/journal-database.ts.
const journalDatabase = 'fortymm-journal'
const recordsStore = 'records'

export class NewMatchPage {
  private readonly page: Page
  readonly heading: Locator
  readonly startMatch: Locator
  readonly saveFailed: Locator
  // The scoring page Start match opens: game 1 of the new match.
  readonly gameOneHeading: Locator

  constructor(page: Page) {
    this.page = page
    this.heading = page.getByRole('heading', { level: 1, name: 'New match' })
    this.startMatch = page.getByRole('button', { name: 'Start match' })
    this.saveFailed = page.getByText('This match couldn’t be saved on this device.')
    this.gameOneHeading = page.getByRole('heading', { level: 1, name: 'Enter game 1 score.' })
  }

  async goto() {
    await this.page.goto('/matches/new')
  }

  // Resolves once the service worker (production builds only) has precached the app and controls
  // this page, so the pages Start match opens load with no network.
  async waitUntilAvailableOffline() {
    await this.page.waitForFunction('navigator.serviceWorker.controller !== null')
  }

  // The id of the match whose scoring page is open, from the address
  // (/matches/<id>/games/1/scores/edit).
  async findOpenMatchId(): Promise<string> {
    await this.gameOneHeading.waitFor()
    const match = /^\/matches\/([0-9a-f]{64})\/games\/1\/scores\/edit$/.exec(
      new URL(this.page.url()).pathname,
    )
    if (!match) throw new Error(`not a match's scoring page: ${this.page.url()}`)
    return match[1]!
  }

  // The state of the journal's entry for `id` ("held", "acknowledged"), and the server's answer
  // kept with it, if any; undefined when the journal holds no such entry.
  journalState(id: string): Promise<{ state: string; answer?: string } | undefined> {
    return this.page.evaluate(
      async ({ journalDatabase, recordsStore, id }) => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(journalDatabase)
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const entry = await new Promise<
          { state: { state: string; answer?: { answer: string } } } | undefined
        >((resolve, reject) => {
          const request = database.transaction(recordsStore, 'readonly').objectStore(recordsStore).get(id)
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        database.close()
        if (entry === undefined) return undefined
        const { state, answer } = entry.state
        return answer === undefined ? { state } : { state, answer: answer.answer }
      },
      { journalDatabase, recordsStore, id },
    )
  }
}
