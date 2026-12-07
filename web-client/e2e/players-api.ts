import type { APIRequestContext } from '@playwright/test'

// How many players GET /api/v1/players lists under exactly `username`, from the real api.
export async function countPlayersNamed(request: APIRequestContext, username: string): Promise<number> {
  const response = await request.get('/api/v1/players', {
    params: { 'filter[username]': username, 'page[size]': 100 },
  })
  if (!response.ok()) throw new Error(`GET /api/v1/players: ${response.status()}`)
  const document = (await response.json()) as { data: { attributes: { username: string } }[] }
  return document.data.filter((player) => player.attributes.username === username).length
}
