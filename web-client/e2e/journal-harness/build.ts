import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { environmentNumber } from '../../src/device/environment-number.ts'

// Playwright's global setup (playwright.config.ts): builds the journal harness (index.html and
// main.ts beside this file) into harnessDirectory, with the real core's wasm. The tests serve it
// on the app's own origin through a route (e2e/journal.page.ts), so it never ships in the app.
// Like every build, it takes its environment number from VITE_FORTYMM_ENVIRONMENT.
export const harnessDirectory = '/tmp/journal-harness'

export default async function buildHarness(): Promise<void> {
  // This build does not load vite.config.ts, so it makes the same check itself.
  if (environmentNumber(process.env.VITE_FORTYMM_ENVIRONMENT) === undefined) {
    throw new Error('VITE_FORTYMM_ENVIRONMENT must be the environment\'s number in digits')
  }
  await build({
    configFile: false,
    root: fileURLToPath(new URL('.', import.meta.url)),
    base: '/journal-harness/',
    logLevel: 'warn',
    build: { outDir: harnessDirectory, emptyOutDir: true },
  })
}
