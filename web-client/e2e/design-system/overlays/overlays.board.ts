import { type Locator } from '@playwright/test'

// The examples on the Overlays board the app has, by test id: the board up to its Menu.
export type OverlaysExample = 'ex-tooltip' | 'ex-dialog' | 'ex-menu'

// The Overlays board: Overlays.dc.html in the reference, /design-system/overlays in the app.
export interface OverlaysBoard {
  goto(): Promise<void>
  readonly overlaysHeading: Locator
  example(testId: OverlaysExample): Locator
}
