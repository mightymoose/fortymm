import { Avatar } from '../../../design-system/Avatar.tsx'
import { Button } from '../../../design-system/Button.tsx'
import { initialsOf } from '../../../lib/initials.ts'
import { type Opponent } from '../opponent.ts'

// The chosen opponent, in place of the search and the recent opponents (as fortymm-real's match setup shows it): their
// avatar and username, and Change to search again.
export function SelectedOpponent({
  opponent,
  onChange,
}: {
  opponent: Opponent
  onChange: () => void
}) {
  return (
    <div className="fm-field">
      <span className="fm-label">Opponent</span>
      <div className="new-match__person">
        <Avatar initials={initialsOf(opponent.username)} name={opponent.username} />
        <span aria-hidden="true">{opponent.username}</span>
        <Button variant="secondary" size="sm" className="new-match__change" onPress={onChange}>
          Change
        </Button>
      </div>
    </div>
  )
}
