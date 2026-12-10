import { act, screen, within } from '@testing-library/react'

const welcomeName = 'Glad you’re here.'

// Page object for the dashboard screen, at /.
// Construct one after rendering the whole app (see App.page.tsx).
export class DashboardScreenPage {
  get heading() {
    return screen.getByRole('heading', { level: 1, name: welcomeName })
  }

  // Waits for the screen to appear, e.g. after following a link to it.
  findHeading() {
    return screen.findByRole('heading', { level: 1, name: welcomeName })
  }

  // A link of the welcome's: the layout's bars have a New match of their own.
  async findWelcomeLink(name: 'New match' | 'Browse matches') {
    const welcome = await screen.findByRole('region', { name: welcomeName })
    return within(welcome).getByRole('link', { name })
  }

  // The note about the name picked for this device, once its identity is known.
  findGeneratedNameNote() {
    return screen.findByText((_, element) =>
      element?.classList.contains('generated-name-note') === true,
    )
  }

  // The note, or null, once the screen is shown and the identity query has had its turn: for
  // checking that the note is not there.
  async queryGeneratedNameNoteOnceSettled() {
    await this.findHeading()
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    return document.querySelector('.generated-name-note')
  }

  findChangeNameLink() {
    return screen.findByRole('link', { name: 'Change your name' })
  }
}
