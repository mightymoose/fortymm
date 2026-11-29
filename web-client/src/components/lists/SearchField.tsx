import { type Ref, useId } from 'react'
import { Input, Label, SearchField as AriaSearchField } from 'react-aria-components'
import { Button } from '../../design-system/Button.tsx'
import { FieldLabel } from '../../design-system/FieldLabel.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import './lists.css'

// A list's search, in a search landmark: React Aria's SearchField, its label above (or, with
// `isLabelHidden`, only its accessible name, the placeholder showing what to type), a search icon
// at its start and, once there is text, a 44px Clear search button that empties it and keeps
// focus in it. As React Aria has it, that button is left out of the tab order, like a native
// search field's: Escape does the same from the keyboard. `controls` is the id of the list it
// filters, as the user types, so there is no submit. `description` is help under the field; it is
// linked by id here, since React Aria links a description slot only if it is there from the start
// and this one comes and goes (offline).
export function SearchField({
  label,
  isLabelHidden,
  placeholder,
  value,
  onChange,
  controls,
  isDisabled,
  description,
  inputRef,
}: {
  label: string
  isLabelHidden?: boolean
  placeholder?: string
  value: string
  onChange: (value: string) => void
  controls: string
  isDisabled?: boolean
  description?: string
  inputRef?: Ref<HTMLInputElement>
}) {
  const helpId = useId()
  return (
    <div role="search" className="list-search">
      <AriaSearchField
        className="fm-field"
        value={value}
        onChange={onChange}
        isDisabled={isDisabled}
      >
        {({ isEmpty }) => (
          <>
            {isLabelHidden ? <Label className="fm-sr">{label}</Label> : <FieldLabel label={label} />}
            <div className="fm-search">
              <Icon name="search" />
              <Input
                ref={inputRef}
                className="fm-input"
                placeholder={placeholder}
                aria-controls={controls}
                aria-describedby={description === undefined ? undefined : helpId}
              />
              {!isEmpty && (
                <Button variant="ghost" className="fm-search__clear">
                  <Icon name="x" />
                </Button>
              )}
            </div>
            {description !== undefined && (
              <p className="fm-help" id={helpId}>
                {description}
              </p>
            )}
          </>
        )}
      </AriaSearchField>
    </div>
  )
}
