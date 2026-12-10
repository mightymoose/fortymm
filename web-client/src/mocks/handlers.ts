import { health } from './health.ts'
import { matches } from './matches.ts'
import { newMatchOpponents } from './new-match-opponents.ts'
import { newMatchRecentOpponents } from './new-match-recent-opponents.ts'
import { players } from './players.ts'

// The api as tests see it by default: every endpoint answering successfully.
export const handlers = [
  health.ok(),
  players.ok(),
  matches.ok(),
  newMatchRecentOpponents.ok(),
  newMatchOpponents.ok(),
]
