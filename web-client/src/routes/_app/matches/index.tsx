import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { MatchesScreen } from '../../../components/MatchesScreen.tsx'

export const Route = createFileRoute('/_app/matches/')({
  // `q` is the search, as typed; the router reads `?q=77` as a number, so it is coerced back.
  // `state` filters to the matches needing this device's player's signature; anything else is no
  // filter.
  validateSearch: z.object({
    q: z.coerce.string<unknown>().optional(),
    state: z.literal('needs-my-signature').optional().catch(undefined),
  }),
  // The screen waits for the device's identity (whoamiQuery), which takes a moment on the first
  // screen after a page load: only the screen waits, not the layout around it.
  wrapInSuspense: true,
  component: MatchesScreen,
})
