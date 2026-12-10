import pg from 'pg'

// The server's epoch, read from and raised in the dev database itself, as the owner, through the
// api's raise_epoch (migration 0002): only the owner may raise it, and only upwards. The tests read
// the epoch from the database, never from the pull, so they never take the code under test's word
// for it. The epoch is the whole dev database's: a test that raises it would break any other test
// mid-cycle at the time, so only the `epoch` project (playwright.config.ts) runs such tests, one
// at a time, after every other project.
//
// Temporary: until an admin action raises the epoch. Then raise it through that instead, and drop
// E2E_OWNER_DATABASE_URL from mise-tasks/web-client/e2e and mise-tasks/verify.
function ownerUrl(): string {
  const url = process.env.E2E_OWNER_DATABASE_URL
  if (url === undefined) throw new Error('E2E_OWNER_DATABASE_URL is not set: run through ./bin/mise')
  return url
}

async function asOwner<T>(query: string, values: unknown[] = []): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl() })
  await client.connect()
  try {
    const result = await client.query(query, values)
    return result.rows[0] as T
  } finally {
    await client.end()
  }
}

// The server's epoch now.
export async function serverEpoch(): Promise<number> {
  const row = await asOwner<{ epoch: string }>('select epoch from server_epoch')
  return Number(row.epoch)
}

// Raises the server's epoch by one, as an operator does after a restore, and gives the new one.
export async function raiseEpoch(): Promise<number> {
  const row = await asOwner<{ epoch: string }>(
    'select raise_epoch((select epoch from server_epoch) + 1) as epoch',
  )
  return Number(row.epoch)
}
