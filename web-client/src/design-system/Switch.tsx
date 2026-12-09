import { type ReactNode } from 'react'
import { Button as AriaButton } from 'react-aria-components'
import { useToggleState } from 'react-stately'

// A setting that takes effect immediately and stays; never for filtering or changing views. Drawn
// as kit.css's fm-switch, a button with role="switch", so it is React Aria's Button (press, hover
// and focus handling) holding toggle state, rather than useSwitch, which needs an input.
// isSelected makes it controlled, for a switch whose state its page can also change.
export function Switch({
  isDisabled,
  isSelected,
  defaultSelected,
  onChange,
  children,
}: {
  isDisabled?: boolean
  isSelected?: boolean
  defaultSelected?: boolean
  onChange?: (isSelected: boolean) => void
  children: ReactNode
}) {
  const state = useToggleState({ isSelected, defaultSelected, onChange })
  return (
    <AriaButton
      className="fm-switch"
      isDisabled={isDisabled}
      onPress={state.toggle}
      render={(props) => <button {...props} role="switch" aria-checked={state.isSelected} />}
    >
      <span className="fm-switch__track" />
      {children}
    </AriaButton>
  )
}
