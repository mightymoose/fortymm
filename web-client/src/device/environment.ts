import { environmentNumber } from './environment-number.ts'

// The environment this build was made for (see environment-number.ts), or undefined if the build
// has none. Read on each call, so a test can stub it with vi.stubEnv.
export function deviceEnvironment(): number | undefined {
  return environmentNumber(import.meta.env.VITE_FORTYMM_ENVIRONMENT)
}
