import { createLink } from '@tanstack/react-router'
import { MenuItem } from './MenuItem.tsx'

// A MenuItem that goes to a page of the app (`to`), through TanStack Router: no page load.
export const MenuItemLink = createLink(MenuItem)
