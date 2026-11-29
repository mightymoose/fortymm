import { screen, waitForElementToBeRemoved, within } from '@testing-library/react'

// The innermost element whose whole text is `text`, however it is split into spans ("25 of 41
// shown").
const wholeText = (text: string) => (_: string, element: Element | null) =>
  element !== null &&
  element.textContent === text &&
  ![...element.children].some((child) => child.textContent === text)

// A match's row: its link's name has `text` in it, such as a player's username between spaces.
const matchLink = (text: string) => ({ name: (name: string) => name.includes(text) })

// Page object for the matches screen, at /matches.
// Construct one after rendering the whole app (see App.page.tsx). The api is MSW's (see
// src/mocks/matches.ts), and nothing is in view until a test says so (mockAllIsIntersecting).
export class MatchesScreenPage {
  get heading() {
    return screen.getByRole('heading', { level: 1, name: 'Matches' })
  }

  // Waits for the screen to appear, e.g. after following a link to it.
  findHeading() {
    return screen.findByRole('heading', { level: 1, name: 'Matches' })
  }

  // The screen's own New match, beside its heading (the bottom bar has one too).
  findNewMatch() {
    return within(screen.getByRole('main')).findByRole('link', { name: 'New match' })
  }

  get searchField() {
    return screen.getByRole('searchbox', { name: 'Search by player' })
  }

  findSearchField() {
    return screen.findByRole('searchbox', { name: 'Search by player' })
  }

  // The search field's own Clear search button, in the search landmark, there once it has text.
  async findFieldClear() {
    return within(await screen.findByRole('search')).findByRole('button', { name: 'Clear search' })
  }

  // The Clear search button that a search with no results offers: the one with words on it, as
  // the field's own shows only an icon.
  findNoResultsClear() {
    return screen.findByText(
      (_, element) => element?.tagName === 'BUTTON' && element.textContent === 'Clear search',
    )
  }

  findShowAll() {
    return screen.findByRole('button', { name: 'Show all matches' })
  }

  // The flash under the heading saying how many matches need your signature, once it says `text`
  // ("3 matches need your signature").
  findFlash(text: string) {
    return screen.findByText(wholeText(text))
  }

  queryFlash() {
    return screen.queryByText(/^matche?s? needs? your signature$/)
  }

  // Resolves once the flash, on the page now, has gone.
  findFlashGone() {
    return waitForElementToBeRemoved(() => this.queryFlash())
  }

  // The flash's action: Review, or Show all while it filters the list.
  findFlashAction(name: 'Review') {
    return screen.findByRole('button', { name })
  }

  // The page's title, "Matches", or "Matches to sign" while the list shows only those.
  findTitle(name: 'Matches' | 'Matches to sign') {
    return screen.findByRole('heading', { level: 1, name })
  }

  // The way back to every match, where breadcrumbs go, while the list shows the matches to sign.
  async findAllMatches() {
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    return within(crumbs).getByRole('link', { name: 'All matches' })
  }

  // The result count, once it says `text`.
  findCount(text: string) {
    return screen.findByText(
      (_, element) => element?.getAttribute('role') === 'status' && element.textContent === text,
    )
  }

  // The list, once it is loading (aria-busy) or not.
  findList({ busy }: { busy: boolean }) {
    return screen.findByRole('list', { name: 'All matches', busy })
  }

  // A list by its name: "On this phone", or "Matches on this phone" offline.
  findListNamed(name: string) {
    return screen.findByRole('list', { name })
  }

  // The row of the one match whose link's name has `text` in it.
  findMatch(text: string) {
    return screen.findByRole('link', matchLink(text))
  }

  queryMatch(text: string) {
    return screen.queryByRole('link', matchLink(text))
  }

  // A username as a row shows it, in the match whose link's name has `text` in it: inside
  // <strong> for an official result's winner.
  async findName(text: string, username: string) {
    return within(await this.findMatch(text)).findByText(username)
  }

  // The part of a username a row marks as what the search matched, in the match with `text`.
  async findMarked(text: string) {
    return (await this.findMatch(text)).querySelector('mark')
  }

  findLoadMore() {
    return screen.findByRole('button', { name: 'Load more matches' })
  }

  findLoadingMore() {
    return screen.findByRole('button', { name: 'Loading more matches…' })
  }

  findStartMatch() {
    return screen.findByRole('link', { name: 'Start a match' })
  }

  // "25 of 41 shown", "End of list · 41 matches", or any other line, however it's split up.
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

  findRetry() {
    return screen.findByRole('button', { name: 'Retry' })
  }

  findTryAgain() {
    return screen.findByRole('button', { name: 'Try again' })
  }

  queryTryAgain() {
    return screen.queryByRole('button', { name: 'Try again' })
  }
}
