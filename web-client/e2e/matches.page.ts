import type { Locator, Page } from '@playwright/test'

// The matches list, at /matches (src/components/MatchesScreen.tsx), against the real api.
export class MatchesPage {
  private readonly page: Page
  public readonly heading: Locator
  public readonly searchField: Locator

  constructor(page: Page) {
    this.page = page
    this.heading = page.getByRole('heading', { level: 1, name: 'Matches' })
    this.searchField = page.getByRole('searchbox', { name: 'Search by player' })
  }

  async goto() {
    await this.page.goto('/matches')
    await this.heading.waitFor()
  }

  // Types `username` into the search field, and resolves once the api has answered that search.
  async search(username: string) {
    const answered = this.page.waitForResponse(
      (response) =>
        response.url().includes('/api/v1/matches') &&
        new URL(response.url()).searchParams.get('filter[player]') === username,
    )
    await this.searchField.fill(username)
    await answered
  }

  // A match's row: the link to its page (/matches/<id>).
  match(id: string): Locator {
    return this.page.getByRole('link').and(this.page.locator(`[href="/matches/${id}"]`))
  }
}
