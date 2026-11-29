import { Icon, type IconName } from '../../design-system/Icon.tsx'
import { LiveMarker } from '../../design-system/LiveMarker.tsx'
import { StatusMarker } from '../../design-system/StatusMarker.tsx'
import type { Match } from '../matches-query.ts'

// Who a signature is awaited from, as this device's player (`me`) sees them: no usernames, so the
// head line stays short. One player's signature is enough for a side, so a match waiting on
// anyone on `me`'s side waits on `me` too (Needs your signature); this is only ever the other side.
function waitingWords({ sides }: Match, me: string | undefined) {
  const mine = sides.find((side) => side.players.some((player) => player.id === me))
  if (mine === undefined) return 'Waiting for a signature'
  return mine.players.length > 1
    ? 'Waiting for the other team to sign'
    : 'Waiting for your opponent to sign'
}

// A neutral status as the kit draws one (.fm-status), with an icon when it has one, drawn in the
// quiet grey instead of the words' colour when `isIconQuiet` (matches.css).
function Status({
  icon,
  isIconQuiet = false,
  children,
}: {
  icon?: IconName
  isIconQuiet?: boolean
  children: string
}) {
  return (
    <span className={isIconQuiet ? 'fm-status match-status--quiet-icon' : 'fm-status'}>
      {icon && <Icon name={icon} />}
      {children}
    </span>
  )
}

// Where a match's result is, as the design system's match row heads draw a status, every one in
// the same weight and colour but Live (matches.css): Live (the live marker, red) while its scores
// are being entered; "Needs your signature" when it waits on this device's player (`me`), with a
// pen; otherwise "Waiting for your opponent to sign" (in doubles "the other team", or "a
// signature" for a match `me` isn't in), with the inline notice's info icon; "Official", with a
// check in the quiet grey, so its words start where every other status's do while a settled
// result draws no more notice than before; "Official · corrected", "Not applied" and "Closed",
// with an icon each; and "On this phone · not sent yet" in the Disconnected pattern (the hollow
// dot), since it is only not on the server yet.
export function MatchStatusLabel({ match, me }: { match: Match; me: string | undefined }) {
  const { status } = match
  switch (status.kind) {
    case 'scoring':
      return <LiveMarker />
    case 'awaitingSignature':
      return status.from.some((player) => player.id === me) ? (
        <Status icon="pen-line">Needs your signature</Status>
      ) : (
        <Status icon="info">{waitingWords(match, me)}</Status>
      )
    case 'official':
      return status.replaced ? (
        <Status icon="history">Official · corrected</Status>
      ) : (
        <Status icon="check" isIconQuiet>
          Official
        </Status>
      )
    case 'notApplied':
      return <Status icon="ban">Not applied</Status>
    case 'closed':
      return <Status icon="lock">Closed</Status>
    case 'onThisPhone':
      return <StatusMarker tone="offline">On this phone · not sent yet</StatusMarker>
  }
}
