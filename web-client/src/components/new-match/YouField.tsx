import { Avatar } from '../../design-system/Avatar.tsx'
import { initialsOf } from '../../lib/initials.ts'

// "You": this device's player, shown, not chosen, as the top bar shows it (avatar and username),
// under a label like the fields below it. Before the device knows who it is, the label alone.
export function YouField({ username }: { username: string | undefined }) {
  return (
    <div className="fm-field">
      <span className="fm-label">You</span>
      {username && (
        <div className="new-match__person">
          <Avatar initials={initialsOf(username)} name={username} />
          <span aria-hidden="true">{username}</span>
        </div>
      )}
    </div>
  )
}
