import { createFileRoute } from '@tanstack/react-router'
import { ScoringScreen } from '../../../components/ScoringScreen.tsx'

// Not under /matches/$matchId's own page ($matchId_): a page of its own, at
// /matches/$matchId/games/$gameNumber/scores/edit, for a game not yet scored or one to correct.
export const Route = createFileRoute('/_app/matches/$matchId_/games/$gameNumber/scores/edit')({
  component: ScoringScreen,
})
