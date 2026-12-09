import { Avatar } from '../../design-system/Avatar.tsx'
import { initialsOf } from '../../lib/initials.ts'

// Who this device is, on the user menu's button (UserMenu): the avatar of its username, worked out
// from its key with no server (src/device/whoami.ts). Its initials are initialsOf the username
// (agile-meerkat-4b8z is AM), and its name is the whole username, which names the button. At
// non-phone widths the whole username is shown beside it too (TopBar.css); assistive technology
// already hears it as the avatar's name, so the shown copy is hidden from it.
//
// The username is provisional until the server confirms it, and for now nothing says so.
export function DeviceAvatar({ username }: { username: string }) {
  return (
    <>
      <Avatar initials={initialsOf(username)} name={username} />
      <span className="top-bar__username" aria-hidden="true">
        {username}
      </span>
    </>
  )
}
