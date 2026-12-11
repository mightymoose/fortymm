import { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect } from 'vitest'
import { matches } from '../mocks/matches.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'
import { jsonApiMediaType } from './players-query.ts'
import {
  getMatchesUrl,
  type Match,
  type MatchesState,
  matchesPageSize,
  matchesQuery,
  newestFirst,
} from './matches-query.ts'

// The real api against this contract: api/contract/matches.json holds documents the real GET
// /api/v1/matches made (api/tests/v1/matches_contract.py; mounted read-only by
// docker-compose.yml), by the path and query asked, for every page of each search, with and
// without a player whose signature they wait on. Each is loaded page by page through
// matchesQuery, once served those documents and once served by the mock (src/mocks/matches.ts)
// holding the same matches, and must give the same pages. The screen's tests run on the mock, so
// they hold for the real api too.
type Contract = {
  pageSize: number
  searches: string[]
  awaiting: string
  documents: Record<string, unknown>
}

// A glob, not an import: the file is outside src, and a production build doesn't have it.
const files = import.meta.glob<Contract>('../../../api/contract/matches.json', {
  eager: true,
  import: 'default',
})
const contract = Object.values(files)[0]

// Every page of `search` that `state` keeps, as matchesQuery loads them: each page's matches and
// total, and whether it links a next page.
async function pagesOf(search: string, state: MatchesState) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Loading stops at the first page with no next page, or at 100 pages.
  const data = await client.fetchInfiniteQuery({ ...matchesQuery(search, state), pages: 100 })
  return data.pages.map(({ matches, total, next }) => ({ matches, total, hasNext: next !== null }))
}

// Serves the real documents, by path and query; anything else is a 404.
function serveRealDocuments() {
  server.use(
    http.get(getMatchesUrl(), ({ request }) => {
      const url = new URL(request.url)
      const document = contract.documents[url.pathname + url.search]
      return document === undefined
        ? new HttpResponse(null, { status: 404 })
        : HttpResponse.json(document as object, { headers: { 'Content-Type': jsonApiMediaType } })
    }),
  )
}

async function realPagesOf(search: string, state: MatchesState) {
  serveRealDocuments()
  return pagesOf(search, state)
}

// Every match, from the real pages of the unfiltered list, put in order the way the mock's own
// list is (newestFirst), so an order the real api got wrong is not copied into the mock.
async function everything(): Promise<Match[]> {
  const all = (await realPagesOf('', 'all')).flatMap((page) => page.matches)
  return all.toSorted(newestFirst)
}

const states = (): [string, MatchesState][] => [
  ['every match', 'all'],
  ['the matches waiting on a player', { awaitingSignatureFrom: contract.awaiting }],
]

describe('the matches contract against the real api', () => {
  it('has the real api’s documents', () => {
    expect(contract?.searches).toContain('')
  })

  it('was made with the page size the client asks for', () => {
    expect(contract.pageSize).toBe(matchesPageSize)
  })

  it('lists more than a page of matches', async () => {
    expect((await everything()).length).toBeGreaterThan(matchesPageSize)
  })

  it('lists a match with a side with no players', async () => {
    expect((await everything()).some((m) => m.sides.some((s) => s.players.length === 0))).toBe(
      true,
    )
  })

  describe.each(contract?.searches ?? [])('searching %j', (search) => {
    it.each(states())('loads the same pages of %s from the real api as from the mock', async (_name, state) => {
      const real = await realPagesOf(search, state)
      server.use(matches.ok({ all: await everything() }))
      expect(real).toEqual(await pagesOf(search, state))
    })
  })
})
