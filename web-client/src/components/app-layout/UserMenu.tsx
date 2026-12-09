import { useQuery } from '@tanstack/react-query'
import { MenuTrigger } from 'react-aria-components'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import { Menu } from '../../design-system/Menu.tsx'
import { MenuItemLink } from '../../design-system/MenuItemLink.tsx'
import { whoamiQuery } from '../../device/whoami-query.ts'
import { DeviceAvatar } from './DeviceAvatar.tsx'

// The user menu, at the far end of the top bar at every width: a button that opens a Menu (the
// Overlays board's), which holds Settings. Settings is in no other navigation, so the button is
// always there: while the device's identity is being worked out, or when it has none (no key, or
// the core failed to load), it is an icon-only ghost button named "Menu" (the kit's
// fm-btn--ghost fm-btn--icon, as the board's sheets' Close is), since the boards draw no avatar
// without initials. Once the device knows who it is, it is the device's avatar (DeviceAvatar),
// and its username names it and the menu.
//
// The two take the same place: on phones both are 40px square, so the top bar doesn't move when
// the username arrives. At non-phone widths the username shown beside the avatar widens the
// button towards the brand; it is out of the bar's flow (TopBar.css), so nothing else moves.
export function UserMenu() {
  const whoami = useQuery(whoamiQuery)
  const username = whoami.data?.ok ? whoami.data.identity.username : undefined

  return (
    <span className="top-bar__menu">
      <MenuTrigger>
        {username === undefined ? (
          <Button variant="ghost" isIconOnly aria-label="Menu">
            <Icon name="user-round" />
          </Button>
        ) : (
          <Button variant="ghost" className="top-bar__account">
            <DeviceAvatar username={username} />
          </Button>
        )}
        <Menu>
          <MenuItemLink to="/settings">Settings</MenuItemLink>
        </Menu>
      </MenuTrigger>
    </span>
  )
}
