import type { Browser, BrowserContext, BrowserServer, LaunchOptions } from '@playwright/test'
import { killRenderers, reaped } from './kill-renderers.ts'
import { JournalPage, serveHarness } from './journal.page.ts'

// What the kill tests (sync-kill.spec.ts, pull-kill*.spec.ts) share: a browser of a test's own,
// whose renderers are killed with SIGKILL (kill-renderers.ts) as the operating system kills an
// app, and a new tab once they are gone.

export type Launch = {
  playwright: {
    chromium: {
      launchServer(options: LaunchOptions): Promise<BrowserServer>
      connect(wsEndpoint: string): Promise<Browser>
    }
  }
  launchOptions: LaunchOptions
  channel?: string
}


// A browser of its own, so its renderers are this run's alone. Runs `body` and closes it.
export async function withBrowser<T>(
  { playwright, launchOptions, channel }: Launch,
  body: (context: BrowserContext, server: BrowserServer) => Promise<T>,
): Promise<T> {
  const server = await playwright.chromium.launchServer({ ...launchOptions, channel })
  const browser = await playwright.chromium.connect(server.wsEndpoint())
  try {
    const context = await browser.newContext()
    await serveHarness(context)
    return await body(context, server)
  } finally {
    await browser.close()
    await server.close()
  }
}

// Kills every renderer of `server`, waits until `tab` is gone and the browser has reaped them.
export async function kill(server: BrowserServer, tab: JournalPage) {
  const crashed = new Promise((gone) => {
    tab.page.once('crash', gone)
    tab.page.once('close', gone)
  })
  const killed = killRenderers(server)
  if (killed.length === 0) throw new Error('no renderer to kill')
  await crashed
  // The tab's crash says only that its own renderer is gone. Wait for the others killed too,
  // or the tab opened next can be handed a dead one and never open.
  if (!(await reaped(killed))) throw new Error('the browser did not reap the killed renderers')
}

// A new tab once the killed renderer is gone (see journal-kill-at-step.spec.ts).
export async function openAfterKill(context: BrowserContext): Promise<JournalPage> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await JournalPage.open(context, 5000)
    } catch (error) {
      // A backstop: with reaped() waited for, a tab should always open first time.
      console.log(`backstop: no tab after a kill, attempt ${attempt}: ${String(error)}`)
      if (attempt === 10) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}
