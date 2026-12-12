import { useParams } from '@tanstack/react-router'
import { ScoreForm } from './scoring/ScoreForm.tsx'
import './scoring/scoring.css'

// Scoring a game, at /matches/$matchId/games/$gameNumber/scores/edit (Start match on the new match
// screen comes here, for game 1): its heading and the game's score form.
//
// Temporary: Save game keeps nothing yet. Saving a game, and moving on to the next, come with the
// core's score record.
export function ScoringScreen() {
  const { matchId, gameNumber } = useParams({ from: '/_app/matches/$matchId_/games/$gameNumber/scores/edit' })
  return (
    <div className="scoring">
      <h1 className="scoring__title">Enter game {gameNumber} score.</h1>
      {/* Keyed, so another game's page opens a fresh form rather than keep this one's. */}
      <ScoreForm key={`${matchId}/${gameNumber}`} game={Number(gameNumber)} onSave={() => {}} />
    </div>
  )
}
