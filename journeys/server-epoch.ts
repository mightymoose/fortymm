import pg from 'pg'

// The server's epoch, raised in the dev database itself, as the owner, through the api's
// raise_epoch (migration 0002): only the owner may raise it, and only upwards. The journeys read
// the epoch from the database, never from the pull, so they never take the code under test's word
// for it. The epoch is the whole dev database's: a journey that raises it would break any other
// journey mid-cycle at the time, so only the `epoch` project (playwright.config.ts) runs such
// journeys, one at a time, after every other project. (The web client's e2e tests have their own
// copy, web-client/e2e/server-epoch.ts: the journeys cannot load pg from that directory.)
//
// Temporary: until an admin action raises the epoch. Then raise it through that instead, and drop
// JOURNEYS_OWNER_DATABASE_URL from mise-tasks/journeys/test and mise-tasks/verify.
function ownerUrl(): string {
  const url = process.env.JOURNEYS_OWNER_DATABASE_URL
  if (url === undefined) throw new Error('JOURNEYS_OWNER_DATABASE_URL is not set: run through ./bin/mise')
  return url
}

// Raises the server's epoch by one, as an operator does after a restore, and gives the new one.
export async function raiseEpoch(): Promise<number> {
  const client = new pg.Client({ connectionString: ownerUrl() })
  await client.connect()
  try {
    const result = await client.query<{ epoch: string }>(
      'select raise_epoch((select epoch from server_epoch) + 1) as epoch',
    )
    return Number(result.rows[0].epoch)
  } finally {
    await client.end()
  }
}
