import type { MatchStatus } from '../matches-query.ts'

const notApplied = {
  closed: 'The match was closed before this result took effect.',
  superseded: 'Something else became official first.',
  notAllowed: 'Only an official can change this result.',
} as const

// The line under a match's sides that says what became of its result, for those it needs saying
// for: a corrected result's earlier one, why a result was not applied, and a match closed
// without one.
export function matchNote(status: MatchStatus) {
  switch (status.kind) {
    case 'official':
      return status.replaced
        ? `Replaced an earlier result of ${status.replaced[0]}–${status.replaced[1]}.`
        : undefined
    case 'notApplied':
      return notApplied[status.reason]
    case 'closed':
      return 'Closed without a result.'
    default:
      return undefined
  }
}
