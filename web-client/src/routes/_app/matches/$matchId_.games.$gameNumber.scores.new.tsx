import { createFileRoute } from '@tanstack/react-router'
import { NewScoreScreen } from '../../../components/NewScoreScreen.tsx'

// Not under /matches/$matchId's own page ($matchId_): a page of its own, at
// /matches/$matchId/games/$gameNumber/scores/new.
export const Route = createFileRoute('/_app/matches/$matchId_/games/$gameNumber/scores/new')({
  component: NewScoreScreen,
})
