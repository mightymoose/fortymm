import { Link } from '@tanstack/react-router'
import { useLocale } from 'react-aria'
import { Icon } from '../../design-system/Icon.tsx'
import { initialsOf } from '../initials.ts'
import { useRecency } from '../lists/recency.ts'
import type { User } from '../users-query.ts'

// One user in the users list, the whole row one link to them: their avatar, their username in
// full (a long one wraps anywhere), their kind of account as quiet text with an icon, how many
// matches they've played and when they last did. On phones the details are a second line; wide,
// they are columns (UserColumns names them, for sighted users only), so the words the columns
// stand for ("matches", "Last played") are still read out (users.css). The spaces between the
// parts are for the link's name; a flex or grid container doesn't draw them.
export function UserRow({ user }: { user: User }) {
  const { locale } = useLocale()
  const recency = useRecency()
  const plural = new Intl.PluralRules(locale).select(user.matchCount)
  return (
    <li>
      <Link className="user-row" to="/users/$userId" params={{ userId: user.id }}>
        <span className="fm-avatar" aria-hidden="true">
          {initialsOf(user.username)}
        </span>
        <span className="user-row__main">
          <span className="user-row__name">{user.username}</span>{' '}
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
                  <span className="num">{new Intl.NumberFormat(locale).format(user.matchCount)}</span>{' '}
                  <span className="user-row__narrow">{plural === 'one' ? 'match' : 'matches'}</span>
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
