import { type ReactNode, useRef } from 'react'
import { useButton, useComboBox, useFilter, useListBox } from 'react-aria'
import { Item, useComboBoxState } from 'react-stately'
import { type ComboBoxItem } from './ComboBoxItem.ts'
import { ComboBoxOption } from './ComboBoxOption.tsx'
import { Icon } from './Icon.tsx'

// A searchable picker (fm-combo): type to narrow the list, pick with the keyboard or pointer.
// React Aria's useComboBox, useListBox and useOption on kit.css's markup; the list drops below the
// field, positioned by kit.css, rather than in a popover. Matching ignores case and accents.
//
// Searched elsewhere (a server): pass onInputChange, and `items` are shown as given, unfiltered.
// `listMessage` is a line at the end of the open list (fm-combo__empty), e.g. "Searching…" or why
// nothing was found; the list opens for it even with no items.
//
// isClearable: while the field holds text, a small × at its right edge (fm-combo__clear) empties it
// in one tap and closes the list, leaving the focus in the field. Like a search field's clear
// button it is for pointers and touch only, out of the tab order: on the keyboard, Escape empties
// the field.
export function ComboBox({
  label,
  items,
  placeholder,
  description,
  defaultInputValue,
  onSelectionChange,
  onInputChange,
  listMessage,
  isClearable,
}: {
  label: string
  items: readonly ComboBoxItem[]
  placeholder?: string
  description?: string
  defaultInputValue?: string
  onSelectionChange?: (id: string | null) => void
  onInputChange?: (value: string) => void
  listMessage?: ReactNode
  isClearable?: boolean
}) {
  const { contains } = useFilter({ sensitivity: 'base' })
  const isSearchedElsewhere = onInputChange !== undefined
  const props = {
    label,
    placeholder,
    description,
    ...(isSearchedElsewhere
      ? { items, onInputChange, allowsEmptyCollection: true }
      : { defaultItems: items, defaultFilter: contains }),
    defaultInputValue,
    onSelectionChange: (key: unknown) => onSelectionChange?.(key === null ? null : String(key)),
    children: (item: ComboBoxItem) => (
      <Item key={item.id} textValue={item.name}>
        {item.name}
      </Item>
    ),
  }
  const state = useComboBoxState(props)
  const inputRef = useRef<HTMLInputElement>(null)
  const listBoxRef = useRef<HTMLUListElement>(null)
  const { labelProps, inputProps, listBoxProps, descriptionProps } = useComboBox(
    { ...props, inputRef, listBoxRef, popoverRef: listBoxRef },
    state,
  )
  const { listBoxProps: listProps } = useListBox(listBoxProps, state, listBoxRef)
  const clearRef = useRef<HTMLButtonElement>(null)
  const { buttonProps: clearProps } = useButton(
    {
      'aria-label': 'Clear search',
      excludeFromTabOrder: true,
      preventFocusOnPress: true,
      onPress: () => {
        state.setInputValue('')
        state.close()
        inputRef.current?.focus()
      },
    },
    clearRef,
  )
  const hasContent = state.collection.size > 0 || Boolean(listMessage)

  return (
    <div className="fm-field">
      <label {...labelProps} className="fm-label">
        {label}
      </label>
      <div className="fm-combo">
        <Icon name="search" />
        <input {...inputProps} ref={inputRef} className="fm-input" />
        {isClearable && state.inputValue !== '' && (
          <button
            {...clearProps}
            ref={clearRef}
            className="fm-btn fm-btn--ghost fm-btn--icon fm-btn--sm fm-combo__clear"
          >
            <Icon name="x" size="sm" />
          </button>
        )}
        {/* Drawn whenever it is open, even with nothing in it yet: React Aria hides everything
            outside the field and its list while it is open, so a list that appears later would be
            hidden too. */}
        {state.isOpen && (
          <ul
            {...listProps}
            ref={listBoxRef}
            className="fm-combo__list fm-overlay"
            style={hasContent ? undefined : { display: 'none' }}
          >
            {[...state.collection].map((item) => (
              <ComboBoxOption key={item.key} item={item} state={state} query={state.inputValue} />
            ))}
            {listMessage && (
              <li role="presentation" className="fm-combo__empty">
                {listMessage}
              </li>
            )}
          </ul>
        )}
      </div>
      {description && (
        <p {...descriptionProps} className="fm-help">
          {description}
        </p>
      )}
    </div>
  )
}
