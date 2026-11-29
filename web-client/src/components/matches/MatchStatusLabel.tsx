import { Icon, type IconName } from '../../design-system/Icon.tsx'
import type { MatchStatus } from '../matches-query.ts'

type Label = { icon: IconName; words: string; tone?: 'you' | 'quiet' | 'phone' }

function labelOf(status: MatchStatus, me: string | undefined): Label {
  switch (status.kind) {
    case 'scoring':
      return { icon: 'pencil', words: 'Scores being entered' }
    case 'awaitingSignature':
      return status.from.some((player) => player.id === me)
        ? { icon: 'pen-line', words: 'Needs your signature', tone: 'you' }
        : { icon: 'pen-line', words: `Waiting for ${status.from[0].username} to sign` }
    case 'official':
      return status.replaced
        ? { icon: 'history', words: 'Official · corrected' }
        : { icon: 'badge-check', words: 'Official' }
    case 'notApplied':
      return { icon: 'ban', words: 'Not applied', tone: 'quiet' }
    case 'closed':
      return { icon: 'lock', words: 'Closed', tone: 'quiet' }
    case 'onThisPhone':
      return { icon: 'smartphone', words: 'On this phone · not sent yet', tone: 'phone' }
  }
}

// Where a match's result is, as an icon and words (kit .fm-status), so colour is never the only
// cue: "Scores being entered", "Needs your signature" (when `me`, this device's player id, is one
// it waits on) or "Waiting for tomas_r to sign", "Official", "Official · corrected",
// "Not applied", "Closed" and "On this phone · not sent yet". Those that ask nothing more of anyone
// are quiet; one saved on this phone is never an error, only not on the server yet.
export function MatchStatusLabel({ status, me }: { status: MatchStatus; me: string | undefined }) {
  const { icon, words, tone } = labelOf(status, me)
  return (
    <span className={tone ? `fm-status fm-status--${tone}` : 'fm-status'}>
      <Icon name={icon} />
      {words}
    </span>
  )
}
