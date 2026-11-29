import { health } from './health.ts'
import { matches } from './matches.ts'
import { users } from './users.ts'

// The api as tests see it by default: every endpoint answering successfully.
export const handlers = [health.ok(), users.ok(), matches.ok()]
