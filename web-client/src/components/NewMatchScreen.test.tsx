import { describe, expect } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { newMatchOpponents } from '../mocks/new-match-opponents.ts'
import { newMatchRecentOpponents } from '../mocks/new-match-recent-opponents.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'

const phoebe = { id: 'a'.repeat(64), username: 'phoebe-lark-7q2x' }
const otto = { id: 'b'.repeat(64), username: 'otto-wren-3k9d' }

async function renderNewMatch() {
  const app = await AppPage.render('/matches/new')
  return app.newMatch
}

// A search for "Ph" finds Phoebe.
const findPhoebe = () => newMatchOpponents.ok({ all: async () => [phoebe, otto] })

describe('NewMatchScreen', () => {
  describe('recent opponents', () => {
    it('shows them under the search', async () => {
      server.use(newMatchRecentOpponents.ok({ recent: [otto] }))
      const page = await renderNewMatch()
      expect(await page.findRecentOpponent(otto.username)).toBeInTheDocument()
    })

    it('makes the one you press your opponent', async ({ user }) => {
      server.use(newMatchRecentOpponents.ok({ recent: [otto] }))
      const page = await renderNewMatch()
      await user.click(await page.findRecentOpponent(otto.username))
      expect(await page.findChosenOpponent(otto.username)).toBeInTheDocument()
    })
  })

  describe('when recent opponents fail to load', () => {
    it('says so', async () => {
      server.use(newMatchRecentOpponents.serverError())
      const page = await renderNewMatch()
      expect(await page.findRecentFailed()).toBeInTheDocument()
    })

    it('loads them again on Retry', async ({ user }) => {
      server.use(
        newMatchRecentOpponents.serverError({ once: true }),
        newMatchRecentOpponents.ok({ recent: [otto] }),
      )
      const page = await renderNewMatch()
      await user.click(await page.findRetry())
      expect(await page.findRecentOpponent(otto.username)).toBeInTheDocument()
    })

    // The search stands on its own: it still finds and chooses a player.
    it('still lists a player the search finds', async ({ user }) => {
      server.use(newMatchRecentOpponents.serverError(), findPhoebe())
      const page = await renderNewMatch()
      await page.findRecentFailed()
      await page.opponentSearch.type(user, 'Ph')
      expect(await page.opponentSearch.findOption(phoebe.username)).toBeInTheDocument()
    })

    it('still lets you choose a player the search finds', async ({ user }) => {
      server.use(newMatchRecentOpponents.serverError(), findPhoebe())
      const page = await renderNewMatch()
      await page.findRecentFailed()
      await page.opponentSearch.type(user, 'Ph')
      await user.click(await page.opponentSearch.findOption(phoebe.username))
      expect(await page.findChosenOpponent(phoebe.username)).toBeInTheDocument()
    })
  })

  describe('when a search fails', () => {
    const failFirstSearch = () =>
      server.use(newMatchOpponents.serverError({ search: 'Ph', once: true }), findPhoebe())

    it('says so in the dropdown', async ({ user }) => {
      failFirstSearch()
      const page = await renderNewMatch()
      await page.opponentSearch.type(user, 'Ph')
      expect(await page.findSearchFailed()).toBeInTheDocument()
    })

    it('keeps what you typed on Try again', async ({ user }) => {
      failFirstSearch()
      const page = await renderNewMatch()
      await page.opponentSearch.type(user, 'Ph')
      await user.click(await page.findTryAgain())
      expect(await page.opponentSearch.findField()).toHaveValue('Ph')
    })

    it('searches again on Try again', async ({ user }) => {
      failFirstSearch()
      const page = await renderNewMatch()
      await page.opponentSearch.type(user, 'Ph')
      await user.click(await page.findTryAgain())
      expect(await page.opponentSearch.findOption(phoebe.username)).toBeInTheDocument()
    })
  })

  describe('the ×', () => {
    it('empties the field', async ({ user }) => {
      server.use(findPhoebe())
      const page = await renderNewMatch()
      await page.opponentSearch.type(user, 'Ph')
      await user.click(await page.opponentSearch.findClear())
      expect(await page.opponentSearch.findField()).toHaveValue('')
    })

    it('closes the dropdown', async ({ user }) => {
      server.use(findPhoebe())
      const page = await renderNewMatch()
      await page.opponentSearch.type(user, 'Ph')
      await page.opponentSearch.findOption(phoebe.username)
      await user.click(await page.opponentSearch.findClear())
      expect(page.opponentSearch.queryDropdown()).not.toBeInTheDocument()
    })
  })
})
