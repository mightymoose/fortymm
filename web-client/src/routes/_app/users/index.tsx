import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { UsersScreen } from '../../../components/UsersScreen.tsx'

export const Route = createFileRoute('/_app/users/')({
  // `q` is the search, as typed. The router reads `?q=77` as a number, so it is coerced back.
  validateSearch: z.object({ q: z.coerce.string<unknown>().optional() }),
  component: UsersScreen,
})
