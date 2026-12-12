import { screen } from '@testing-library/react'

// Page object for a game's scoring screen, at /matches/$matchId/games/$gameNumber/scores/edit.
// Construct one after rendering the whole app (see App.page.tsx).
export class ScoringScreenPage {
  // Waits for game `game`'s screen to appear, e.g. after Start match opens it.
  findHeading(game: number) {
    return screen.findByRole('heading', { level: 1, name: `Enter game ${game} score.` })
  }

  findYours() {
    return screen.findByRole('textbox', { name: 'Your score' })
  }

  findTheirs() {
    return screen.findByRole('textbox', { name: 'Opponent’s score' })
  }

  findSave() {
    return screen.findByRole('button', { name: 'Save game' })
  }

  // The one error line under the fields.
  findError() {
    return screen.findByRole('alert')
  }

  queryError() {
    return screen.queryByRole('alert')
  }
}
