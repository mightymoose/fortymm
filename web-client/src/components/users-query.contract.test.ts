import { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect } from 'vitest'
import { server } from '../mocks/server.ts'
import { users } from '../mocks/users.ts'
import { it } from '../setupTests.ts'
import { getUsersUrl, jsonApiMediaType, usersPageSize, usersQuery, type User } from './users-query.ts'

// The real api against this contract: api/contract/users.json holds documents the real GET
// /api/v1/users made (api/tests/v1/users_contract.py; mounted read-only by docker-compose.yml),
// by the path and query asked, for every page of each search. Each search is loaded page by page
// through usersQuery, once served those documents and once served by the mock (src/mocks/users.ts)
// holding the same users, and must give the same pages. The screen's tests run on the mock, so
// they hold for the real api too.
type Contract = {
  pageSize: number
  searches: string[]
  documents: Record<string, unknown>
}

// A glob, not an import: the file is outside src, and a production build doesn't have it.
const files = import.meta.glob<Contract>('../../../api/contract/users.json', {
  eager: true,
  import: 'default',
})
const contract = Object.values(files)[0]

// Every page of `search`, as usersQuery loads them: each page's users and total, and whether it
// links a next page.
async function pagesOf(search: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Loading stops at the first page with no next page, or at 100 pages.
  const data = await client.fetchInfiniteQuery({ ...usersQuery(search), pages: 100 })
  return data.pages.map(({ users, total, next }) => ({ users, total, hasNext: next !== null }))
}

// Serves the real documents, by path and query; anything else is a 404.
function serveRealDocuments() {
  server.use(
    http.get(getUsersUrl(), ({ request }) => {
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

// Every user, from the real pages of the unfiltered list, put in order the way the mock's own list
// is (A to Z by username, then id), so an order the real api got wrong is not copied into the mock.
async function everyone(): Promise<User[]> {
  const all = (await realPagesOf('')).flatMap((page) => page.users)
  return all.toSorted((a, b) =>
    a.username !== b.username ? (a.username < b.username ? -1 : 1) : a.id < b.id ? -1 : 1,
  )
}

describe('the users contract against the real api', () => {
  it('has the real api’s documents', () => {
    expect(contract?.searches).toContain('')
  })

  it('was made with the page size the client asks for', () => {
    expect(contract.pageSize).toBe(usersPageSize)
  })

  describe.each(contract?.searches ?? [])('searching %j', (search) => {
    it('loads the same pages from the real api as from the mock', async () => {
      const real = await realPagesOf(search)
      server.use(users.ok({ all: await everyone() }))
      expect(real).toEqual(await pagesOf(search))
    })
  })
})
