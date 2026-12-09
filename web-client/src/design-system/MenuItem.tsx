import { MenuItem as AriaMenuItem, type MenuItemProps } from 'react-aria-components'
import './MenuItem.css'

// An item in a Menu (the kit's .fm-menu__item): bg-hover while pointed at or focused from the
// keyboard. Given an href, it is a link: use MenuItemLink, which is this wired to TanStack Router.
export function MenuItem<T extends object>(props: Omit<MenuItemProps<T>, 'className'>) {
  return <AriaMenuItem {...props} className="fm-menu__item" />
}
