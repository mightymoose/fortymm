import { useContext, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  Menu as AriaMenu,
  OverlayTriggerStateContext,
  Popover,
  PopoverContext,
  useSlottedContext,
  type MenuProps,
} from 'react-aria-components'

// A menu (the kit's .fm-menu on an .fm-overlay: the Overlays board's Menu), for the button before
// it in a React Aria <MenuTrigger>. It opens under the button, its end edge lined up with the
// button's, 6px below it as the board's menubar menus are. React Aria gives it the ARIA menu
// button's behaviour: labelled by its button; arrows, Home, End and typing to move between items;
// Escape, choosing an item, or a press outside it or on its button to close it, focus going back
// to the button.
//
// Tab is the exception: React Aria's popover keeps focus inside the menu, where the ARIA menu
// button pattern has Tab close it and move on in the page. So on Tab (and Shift+Tab) this keeps
// the key from React Aria's focus trap, closes the menu at once and focuses its button, and lets
// the browser's own Tab move on from there, to what follows the button (or, Shift+Tab, precedes
// it).
//
// Its items are MenuItems and MenuItemLinks; a divider is an <hr>, as on the board.
export function Menu<T extends object>(props: Omit<MenuProps<T>, 'className'>) {
  const state = useContext(OverlayTriggerStateContext)
  const triggerRef = useSlottedContext(PopoverContext)?.triggerRef

  function tabOut(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab') return
    event.stopPropagation()
    flushSync(() => state?.close())
    const trigger = triggerRef?.current
    if (trigger instanceof HTMLElement) trigger.focus()
  }

  return (
    <Popover placement="bottom end" offset={6}>
      <div onKeyDown={tabOut}>
        <AriaMenu {...props} className="fm-overlay fm-menu" />
      </div>
    </Popover>
  )
}
