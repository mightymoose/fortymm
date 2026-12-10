import type { Locator, Page } from '@playwright/test'

// The settings screen, at /settings (src/components/SettingsScreen.tsx).
export class SettingsPage {
  public readonly heading: Locator

  constructor(page: Page) {
    this.heading = page.getByRole('heading', { level: 1, name: 'Settings' })
  }
}
