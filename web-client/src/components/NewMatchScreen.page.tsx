import { screen, within } from '@testing-library/react'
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

  // Start match, in the card's foot.
  findStartMatch() {
    return screen.findByRole('button', { name: 'Start match' })
  }

  // One of the match formats ("1 game", "Best of 3" and so on).
  findFormat(label: string) {
    return screen.findByRole('radio', { name: label })
  }

  // The Rated switch.
  findRated() {
    return screen.findByRole('switch', { name: 'Rated' })
  }

  // The alert when the match couldn’t be saved.
  findSaveFailed() {
    return screen.findByText('This match couldn’t be saved on this device.')
  }

  // Try again, in that alert.
  async findTryAgainSaving() {
    return within(await screen.findByRole('alert')).findByRole('button', { name: 'Try again' })
  }
}
