import { Link } from '@tanstack/react-router'
import { Icon } from '../../design-system/Icon.tsx'
import { initialsOf } from '../../lib/initials.ts'
import { useRecency } from '../../lib/recency.ts'
import { useCount } from '../../lib/useCount.ts'
import { Highlight } from '../lists/Highlight.tsx'
import type { User } from '../users-query.ts'

// One user in the users list, the whole row one link to them: their avatar, their username in
// full (a long one wraps anywhere), their kind of account as quiet text with an icon (on phones
// only read out, so the details fit one line), how many matches they've played and when they
// last did. On phones the details are a second line; wide,
// they are columns (UserColumns names them, for sighted users only), so the words the columns
// stand for ("matches", "Last played") are still read out (users.css). The spaces between the
// parts are for the link's name; a flex or grid container doesn't draw them. The part of the
// username the list's `search` matched is marked.
export function UserRow({ user, search }: { user: User; search: string }) {
  const recency = useRecency()
  const matches = useCount({ one: 'match', other: 'matches' })
  return (
    <li>
      <Link className="user-row list-row" to="/users/$userId" params={{ userId: user.id }}>
        <span className="fm-avatar" aria-hidden="true">
          {initialsOf(user.username)}
        </span>
        <span className="user-row__main">
          <span className="user-row__name">
            <Highlight text={user.username} search={search} />
          </span>{' '}
          <span className="user-row__meta">
            <span className="user-row__kind">
              {user.account === 'approved' ? (
                <>
                  <Icon name="mail-check" size="sm" />
                  Verified
                </>
              ) : (
                <>
                  <Icon name="user-round" size="sm" />
                  Guest
                </>
              )}
            </span>{' '}
            {user.lastPlayedAt === null ? (
              <>
                <span className="user-row__matches user-row__matches--none">
                  <span className="user-row__wide" aria-hidden="true">
                    —
                  </span>
                  <span className="user-row__narrow">No matches yet</span>
                </span>{' '}
                <span className="user-row__played user-row__played--none user-row__wide">
                  <span aria-hidden="true">—</span>{' '}
                  <span className="fm-sr">Not played yet</span>
                </span>
              </>
            ) : (
              <>
                <span className="user-row__matches">
                  <span className="num">{matches.format(user.matchCount)}</span>{' '}
                  <span className="user-row__narrow">{matches.noun(user.matchCount)}</span>
                </span>{' '}
                <span className="user-row__played">
                  <span className="user-row__narrow">Last played</span>{' '}
                  <time dateTime={user.lastPlayedAt}>{recency(new Date(user.lastPlayedAt))}</time>
                </span>
              </>
            )}
          </span>
        </span>
        <span className="user-row__chevron">
          <Icon name="chevron-right" />
        </span>
      </Link>
    </li>
  )
}
