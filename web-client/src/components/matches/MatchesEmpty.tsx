import { ButtonLink } from '../../design-system/ButtonLink.tsx'
import { Icon } from '../../design-system/Icon.tsx'

// The matches list when the server has no matches at all: a way to log the first.
export function MatchesEmpty() {
  return (
    <div className="fm-empty">
      <b>No matches yet</b>
      <span>Log one after you play. It saves on this phone first, so it works without a connection.</span>
      <ButtonLink variant="primary" to="/matches/new">
        <Icon name="plus" />
        Start a match
      </ButtonLink>
    </div>
  )
}
