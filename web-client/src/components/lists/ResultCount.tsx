import { type ReactNode } from 'react'
import './lists.css'

// A list's result count, in the head row over its rows ("140 players", "Loading players…"). It is
// the list's live region (role="status"), so render it once and change its text: what it says next is
// announced politely. Busy adds the static ring loading buttons have. The words are one span, so the
// ring's flex gap doesn't open up between them.
export function ResultCount({ isBusy, children }: { isBusy?: boolean; children?: ReactNode }) {
  return (
    <p className={isBusy ? 'result-count result-count--busy' : 'result-count'} role="status">
      <span>{children}</span>
    </p>
  )
}
