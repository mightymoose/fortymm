import { Icon, type IconName } from '../../design-system/Icon.tsx'
import { LiveMarker } from '../../design-system/LiveMarker.tsx'
import { StatusMarker } from '../../design-system/StatusMarker.tsx'
import type { Match } from '../matches-query.ts'

// Who a signature is awaited from, as this device's player (`me`) sees them: no usernames, so the
// head line stays short.
function waitingWords({ status, sides }: Match, me: string | undefined) {
  if (status.kind !== 'awaitingSignature') return ''
  const mine = sides.findIndex((side) => side.players.some((player) => player.id === me))
  if (mine === -1) return 'Waiting for a signature'
  const awaited = new Set(status.from.map((player) => player.id))
  return sides[mine].players.some((player) => awaited.has(player.id))
    ? 'Waiting for partner to sign'
    : 'Waiting for opponent to sign'
}

// A neutral status as the kit draws one (.fm-status), with an icon when it has one.
function Status({ icon, children }: { icon?: IconName; children: string }) {
  return (
    <span className="fm-status">
      {icon && <Icon name={icon} />}
      {children}
    </span>
  )
}

// Where a match's result is, as the design system's match row heads draw a status: Live (the live
// marker) while its scores are being entered; "Needs your signature" when it waits on this
// device's player (`me`), with a pen, the one status that is strong (matches.css draws it in the
// status weight and the others in the head line's); otherwise "Waiting for opponent to sign" (or
// partner, or "a signature" for a match `me` isn't in), with the inline notice's info icon, as it
// is only information; "Official", as the board's Final is, words alone;
// "Official · corrected", "Not applied" and "Closed", with an icon each; and "On this phone · not
// sent yet" in the Disconnected pattern (the hollow dot), since it is only not on the server yet.
export function MatchStatusLabel({ match, me }: { match: Match; me: string | undefined }) {
  const { status } = match
  switch (status.kind) {
    case 'scoring':
      return <LiveMarker />
    case 'awaitingSignature':
      return status.from.some((player) => player.id === me) ? (
        <strong className="fm-status">
          <Icon name="pen-line" />
          Needs your signature
        </strong>
      ) : (
        <Status icon="info">{waitingWords(match, me)}</Status>
      )
    case 'official':
      return status.replaced ? (
        <Status icon="history">Official · corrected</Status>
      ) : (
        <Status>Official</Status>
      )
    case 'notApplied':
      return <Status icon="ban">Not applied</Status>
    case 'closed':
      return <Status icon="lock">Closed</Status>
    case 'onThisPhone':
      return <StatusMarker tone="offline">On this phone · not sent yet</StatusMarker>
  }
}
