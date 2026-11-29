import { screen } from '@testing-library/react'

// Page object for a user's screen, at /users/$userId.
// Construct one after rendering the whole app (see App.page.tsx).
export class UserScreenPage {
  get heading() {
    return screen.getByRole('heading', { level: 1, name: 'User' })
  }

  // Waits for the screen to appear, e.g. after following a link to it.
  findHeading() {
    return screen.findByRole('heading', { level: 1, name: 'User' })
  }
}
