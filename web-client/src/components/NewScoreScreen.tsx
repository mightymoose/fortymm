import { useParams } from '@tanstack/react-router'

// Scoring a game, at /matches/$matchId/games/$gameNumber/scores/new (Start match on the new match
// screen comes here, for game 1): a placeholder for now, its heading only.
export function NewScoreScreen() {
  const { gameNumber } = useParams({ from: '/_app/matches/$matchId_/games/$gameNumber/scores/new' })
  return <h1>Game {gameNumber}</h1>
}
