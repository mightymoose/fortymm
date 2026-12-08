import type { Locator, Page } from '@playwright/test'

// The players list, at /players (src/components/PlayersScreen.tsx), against the real api.
export class PlayersPage {
  private readonly page: Page
  public readonly heading: Locator
  public readonly searchField: Locator

  constructor(page: Page) {
    this.page = page
    this.heading = page.getByRole('heading', { level: 1, name: 'Players' })
    this.searchField = page.getByRole('searchbox', { name: 'Search by username' })
  }

  async goto() {
    await this.page.goto('/players')
    await this.heading.waitFor()
  }

  // Types `username` into the search field, and resolves once the api has answered that search.
  async search(username: string) {
    const answered = this.page.waitForResponse(
      (response) =>
        response.url().includes('/api/v1/players') &&
        new URL(response.url()).searchParams.get('filter[username]') === username,
    )
    await this.searchField.fill(username)
    await answered
  }

  // A player's row: its link's name starts with their username ("swift-otter-k2m7 0 matches…").
  player(username: string): Locator {
    return this.page.getByRole('link', {
      name: new RegExp(`^${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `),
    })
  }
}
