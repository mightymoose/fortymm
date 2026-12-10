import { deviceSync } from '../../device/device-sync.ts'
import { whoami } from '../../device/whoami.ts'
import { commitAndSync, type SyncRuns } from '../../journal/sync-triggers.ts'
import { type Draft } from '../../journal/commit.ts'
import { fromHex } from '../../lib/hex.ts'
import { type BestOf } from './best-of.ts'

// What Start match saves: who the opponent is (their player id, lower-case hex), or no one, and the
// terms.
export type MatchChoice = { opponent: string | null; bestOf: BestOf; rated: boolean }

// The match's id (lower-case hex), or why it wasn't saved: the device has no identity, or the
// commit failed (journal/commit.ts's reasons).
export type Started = { ok: true; matchId: string } | { ok: false; reason: string }

// The match a player starts: their own player on the first side and the opponent, or no one, on
// the second. That is this page's habit, not a rule: nothing may assume the viewer is on the first
// side, so a screen showing a match finds the viewer's side by player id.
export function matchDraft(me: Uint8Array, choice: MatchChoice): Draft {
  return {
    kind: 'match',
    sides: [[me], choice.opponent === null ? [] : [fromHex(choice.opponent)]],
    bestOf: choice.bestOf,
    rated: choice.rated,
  }
}

// Signs the match with this device's key and saves it in the journal, then asks for a sync run to
// send it. Saved is saved, online or not: the run sends it when it can. Never throws.
export async function startMatch(choice: MatchChoice, runs: SyncRuns = deviceSync): Promise<Started> {
  const me = await whoami()
  if (!me.ok) return { ok: false, reason: me.reason }
  const { result } = await commitAndSync(runs, matchDraft(fromHex(me.identity.playerId), choice))
  return result.ok ? { ok: true, matchId: result.id } : { ok: false, reason: result.reason }
}
