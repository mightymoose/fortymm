import { screen } from '@testing-library/react'
import { ComboBoxPage } from '../design-system/ComboBox.page.ts'

// Page object for the new match screen, at /matches/new.
// Construct one after rendering the whole app (see App.page.tsx). The api is MSW's (see
// src/mocks/new-match-opponents.ts and src/mocks/new-match-recent-opponents.ts).
export class NewMatchScreenPage {
  // The search for an opponent: its field, its × and its dropdown.
  readonly opponentSearch = new ComboBoxPage('Opponent')

  get heading() {
    return screen.getByRole('heading', { level: 1, name: 'New match' })
  }

  // Waits for the screen to appear, e.g. after following a link to it.
  findHeading() {
    return screen.findByRole('heading', { level: 1, name: 'New match' })
  }

  // A recent opponent's card, named after them.
  findRecentOpponent(username: string) {
    return screen.findByRole('button', { name: username })
  }

  // The chosen opponent, shown in place of the search: their avatar, named after them.
  findChosenOpponent(username: string) {
    return screen.findByRole('img', { name: username })
  }

  // The alert in place of the recent opponents' cards when they couldn't be loaded.
  findRecentFailed() {
    return screen.findByText('Couldn’t load recent opponents')
  }

  // Retry, in that alert.
  findRetry() {
    return screen.findByRole('button', { name: 'Retry' })
  }

  // The line in the search's dropdown when a search failed.
  async findSearchFailed() {
    return (await this.opponentSearch.withinDropdown()).findByText('Couldn’t search for players')
  }

  // Try again, beside that line in the dropdown.
  async findTryAgain() {
    return (await this.opponentSearch.withinDropdown()).findByRole('button', { name: 'Try again' })
  }
}
