import { screen } from '@testing-library/react'

// Page object for a player's screen, at /players/$playerId.
// Construct one after rendering the whole app (see App.page.tsx).
export class PlayerScreenPage {
  get heading() {
    return screen.getByRole('heading', { level: 1, name: 'Player' })
  }

  // Waits for the screen to appear, e.g. after following a link to it.
  findHeading() {
    return screen.findByRole('heading', { level: 1, name: 'Player' })
  }
}
