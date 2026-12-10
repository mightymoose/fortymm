import { screen, waitFor, within } from '@testing-library/react'
import { type UserEvent } from '@testing-library/user-event'

// Page object for one ComboBox (ComboBox.tsx): its field, the × that clears it and the dropdown
// under it. Name it by the field's label; pass `container` to look for it only inside that
// element, when the label alone is not enough.
//
// The ×, and the dropdown while it is open, sit beside the field inside its fm-combo, so they are
// looked for there: another ComboBox's dropdown or × is never found by mistake.
export class ComboBoxPage {
  private readonly label: string
  private readonly container: HTMLElement | undefined

  constructor(label: string, container?: HTMLElement) {
    this.label = label
    this.container = container
  }

  private get scope() {
    return this.container ? within(this.container) : screen
  }

  findField() {
    return this.scope.findByRole('combobox', { name: this.label })
  }

  // Types into the field, which opens the dropdown.
  async type(user: UserEvent, text: string) {
    await user.type(await this.findField(), text)
  }

  // The dropdown, if it is open.
  queryDropdown() {
    const field = this.scope.queryByRole('combobox', { name: this.label })
    return field && dropdownBeside(field)
  }

  // Waits for the dropdown to open.
  async findDropdown() {
    const field = await this.findField()
    return waitFor(() => {
      const dropdown = dropdownBeside(field)
      if (!dropdown) throw new Error(`The ${this.label} dropdown is not open`)
      return dropdown
    })
  }

  // Queries inside the open dropdown, e.g. for its message line and anything in it.
  async withinDropdown() {
    return within(await this.findDropdown())
  }

  // An option in the dropdown.
  async findOption(name: string) {
    return (await this.withinDropdown()).findByRole('option', { name })
  }

  // The × at the field's right edge, by its label. It is for pointers and touch only, so while the
  // dropdown is open React Aria hides it from assistive technology with the rest of the page, and
  // a hidden button has no accessible name to find it by.
  async findClear() {
    return within(comboOf(await this.findField())).findByLabelText('Clear search')
  }
}

// The fm-combo the field sits in, with its × and its dropdown.
const comboOf = (field: HTMLElement) => field.parentElement ?? field

const dropdownBeside = (field: HTMLElement) => within(comboOf(field)).queryByRole('listbox')
