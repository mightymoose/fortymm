import { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect } from 'vitest'
import { server } from '../mocks/server.ts'
import { players } from '../mocks/players.ts'
import { it } from '../setupTests.ts'
import {
  getPlayersUrl,
  jsonApiMediaType,
  playersPageSize,
  playersQuery,
  type Player,
} from './players-query.ts'

// The real api against this contract: api/contract/players.json holds documents the real GET
// /api/v1/players made (api/tests/v1/players_contract.py; mounted read-only by
// docker-compose.yml), by the path and query asked, for every page of each search. Each search is
// loaded page by page through playersQuery, once served those documents and once served by the
// mock (src/mocks/players.ts) holding the same players, and must give the same pages. The
// screen's tests run on the mock, so they hold for the real api too.
type Contract = {
  pageSize: number
  searches: string[]
  documents: Record<string, unknown>
}

// A glob, not an import: the file is outside src, and a production build doesn't have it.
const files = import.meta.glob<Contract>('../../../api/contract/players.json', {
  eager: true,
  import: 'default',
})
const contract = Object.values(files)[0]

// Every page of `search`, as playersQuery loads them: each page's players and total, and whether it
// links a next page.
async function pagesOf(search: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Loading stops at the first page with no next page, or at 100 pages.
  const data = await client.fetchInfiniteQuery({ ...playersQuery(search), pages: 100 })
  return data.pages.map(({ players, total, next }) => ({ players, total, hasNext: next !== null }))
}

// Serves the real documents, by path and query; anything else is a 404.
function serveRealDocuments() {
  server.use(
    http.get(getPlayersUrl(), ({ request }) => {
      const url = new URL(request.url)
      const document = contract.documents[url.pathname + url.search]
      return document === undefined
        ? new HttpResponse(null, { status: 404 })
        : HttpResponse.json(document as object, { headers: { 'Content-Type': jsonApiMediaType } })
    }),
  )
}

async function realPagesOf(search: string) {
  serveRealDocuments()
  return pagesOf(search)
}

// Every player, from the real pages of the unfiltered list, put in order the way the mock's own
// list is (A to Z by username, then id), so an order the real api got wrong is not copied into the
// mock.
async function everyone(): Promise<Player[]> {
  const all = (await realPagesOf('')).flatMap((page) => page.players)
  return all.toSorted((a, b) =>
    a.username !== b.username ? (a.username < b.username ? -1 : 1) : a.id < b.id ? -1 : 1,
  )
}

describe('the players contract against the real api', () => {
  it('has the real api’s documents', () => {
    expect(contract?.searches).toContain('')
  })

  it('was made with the page size the client asks for', () => {
    expect(contract.pageSize).toBe(playersPageSize)
  })

  describe.each(contract?.searches ?? [])('searching %j', (search) => {
    it('loads the same pages from the real api as from the mock', async () => {
      const real = await realPagesOf(search)
      server.use(players.ok({ all: await everyone() }))
      expect(real).toEqual(await pagesOf(search))
    })
  })
})
