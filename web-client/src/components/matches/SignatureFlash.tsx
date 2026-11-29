import { useQuery } from '@tanstack/react-query'
import { Toast } from '../../design-system/Toast.tsx'
import { useCount } from '../../lib/useCount.ts'
import { useOnline } from '../../lib/useOnline.ts'
import { awaitingSignatureCountQuery } from '../matches-query.ts'

// How many matches wait on this device's player's (`me`) signature, as the design system's info
// toast, inline under the matches list's heading: a pen, "3 matches need your signature", and
// Review, which shows only those (`onReview`); while they are all that is shown (`isFiltered`),
// Show all instead (`onShowAll`). It goes once none wait, and is not there without an identity,
// before the count is in, or offline, since only the server can filter by it. Its words change
// only with the count or the filter, so that is when it is announced.
export function SignatureFlash({
  me,
  isFiltered,
  onReview,
  onShowAll,
}: {
  me: string | undefined
  isFiltered: boolean
  onReview: () => void
  onShowAll: () => void
}) {
  const online = useOnline()
  const { data: count } = useQuery({
    ...awaitingSignatureCountQuery(me ?? ''),
    enabled: me !== undefined,
  })
  const { format, noun } = useCount({ one: 'match needs', other: 'matches need' })
  if (me === undefined || !online || count === undefined || count === 0) return null
  return (
    <div className="matches-flash">
      <Toast
        tone="info"
        icon="pen-line"
        actionLabel={isFiltered ? 'Show all' : 'Review'}
        onAction={isFiltered ? onShowAll : onReview}
      >
        <span className="num">{format(count)}</span> {noun(count)} your signature
      </Toast>
    </div>
  )
}
