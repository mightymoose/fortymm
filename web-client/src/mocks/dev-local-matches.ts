import {
  localMatchesDatabase,
  type LocalMatchRow,
  readLocalMatches,
  saveLocalMatch,
} from '../device/local-matches.ts'
import { whoami } from '../device/whoami.ts'
import { allUsers } from './users.ts'

// Temporary, until the journal saves matches on this phone: the dev server's matches saved on
// this phone (see src/main.tsx), so the matches list shows some. Three for this device's player:
// a singles against a player the server hasn't seen (a provisional username), one against a known
// player, and a doubles. Their ids are none of the mock server's, so none is on the server yet.
// Seeded once, into an empty table, so a reload keeps the same ones.

const hour = 60 * 60_000

// Players the server hasn't seen: only their generated usernames are known.
const unseen = ['5d0b', '9e41'].map((prefix) => ({ id: prefix + 'a7'.repeat(30) }))

export async function seedLocalMatches() {
  const me = await whoami()
  if (!me.ok || (await readLocalMatches()).length > 0) return

  const self = { id: me.identity.playerId }
  const [lin, wes, rosa] = allUsers.slice(0, 3).map(({ id, username }) => ({ id, username }))
  const now = Date.now()
  const at = (hoursAgo: number) => new Date(now - hoursAgo * hour).toISOString()
  const rows: LocalMatchRow[] = [
    {
      id: '0f'.repeat(32),
      playedAt: at(0.2),
      bestOf: 5,
      rated: false,
      sides: [
        { players: [self], gamesWon: 3 },
        { players: [lin], gamesWon: 1 },
      ],
      savedAt: at(0.15),
    },
    {
      id: '1e'.repeat(32),
      playedAt: at(19),
      bestOf: 3,
      rated: false,
      sides: [
        { players: [self], gamesWon: 2 },
        { players: [unseen[0]], gamesWon: 1 },
      ],
      savedAt: at(18.9),
    },
    {
      id: '2d'.repeat(32),
      playedAt: at(44),
      bestOf: 5,
      rated: false,
      sides: [
        { players: [self, wes], gamesWon: 1 },
        { players: [rosa, unseen[1]], gamesWon: 3 },
      ],
      savedAt: at(43.9),
    },
  ]
  for (const row of rows) await saveLocalMatch(row)
}

// For `?mock=no-phone-matches` (see dev-scenario.ts): the matches list with the server's only.
export function clearLocalMatches() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(localMatchesDatabase)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}
