import { screen, within } from '@testing-library/react'

// The innermost element whose whole text is `text`, however it is split into spans ("25 of 140
// shown").
const wholeText = (text: string) => (_: string, element: Element | null) =>
  element !== null &&
  element.textContent === text &&
  ![...element.children].some((child) => child.textContent === text)

// A player's row: its link's name starts with their username ("meera_p 128 matches…").
const playerLink = (username: string) => ({
  name: (name: string) => name.startsWith(`${username} `),
})

// Page object for the players screen, at /players.
// Construct one after rendering the whole app (see App.page.tsx). The api is MSW's (see
// src/mocks/players.ts), and nothing is in view until a test says so (mockAllIsIntersecting).
export class PlayersScreenPage {
  get heading() {
    return screen.getByRole('heading', { level: 1, name: 'Players' })
  }

  // Waits for the screen to appear, e.g. after following a link to it.
  findHeading() {
    return screen.findByRole('heading', { level: 1, name: 'Players' })
  }

  get searchField() {
    return screen.getByRole('searchbox', { name: 'Search by username' })
  }

  findSearchField() {
    return screen.findByRole('searchbox', { name: 'Search by username' })
  }

  // The search field's own Clear search button, in the search landmark, there once it has text.
  async findFieldClear() {
    return within(await screen.findByRole('search')).findByRole('button', { name: 'Clear search' })
  }

  queryFieldClear() {
    return within(screen.getByRole('search')).queryByRole('button', { name: 'Clear search' })
  }

  // The Clear search button that a search with no results offers: the one with words on it, as
  // the field's own shows only an icon.
  findNoResultsClear() {
    return screen.findByText(
      (_, element) => element?.tagName === 'BUTTON' && element.textContent === 'Clear search',
    )
  }

  // The part of a player's username their row marks as what the search matched.
  async findMarked(username: string) {
    return (await this.findPlayer(username)).querySelector('mark')
  }

  // The result count, once it says `text`.
  findCount(text: string) {
    return screen.findByText(
      (_, element) => element?.getAttribute('role') === 'status' && element.textContent === text,
    )
  }

  // The list, once it is loading (aria-busy) or not.
  findList({ busy }: { busy: boolean }) {
    return screen.findByRole('list', { name: 'All players', busy })
  }

  findPlayer(username: string) {
    return screen.findByRole('link', playerLink(username))
  }

  queryPlayer(username: string) {
    return screen.queryByRole('link', playerLink(username))
  }

  queryLoadMore() {
    return screen.queryByRole('button', { name: 'Load more players' })
  }

  findLoadMore() {
    return screen.findByRole('button', { name: 'Load more players' })
  }

  findLoadingMore() {
    return screen.findByRole('button', { name: 'Loading more players…' })
  }

  // "25 of 140 shown", "End of list · 140 players", or any other line, however it's split up.
  findText(text: string) {
    return screen.findByText(wholeText(text))
  }

  // An alert (role="alert"), by its title.
  findAlert(title: string) {
    return screen.findByText(
      (_, element) =>
        element?.getAttribute('role') === 'alert' && !!element.textContent?.startsWith(title),
    )
  }

  queryAlert(title: string) {
    return screen.queryByText(
      (_, element) =>
        element?.getAttribute('role') === 'alert' && !!element.textContent?.startsWith(title),
    )
  }

  findRetry() {
    return screen.findByRole('button', { name: 'Retry' })
  }

  findTryAgain() {
    return screen.findByRole('button', { name: 'Try again' })
  }
}
