import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, vi } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { newMatchOpponents } from '../mocks/new-match-opponents.ts'
import { newMatchRecentOpponents } from '../mocks/new-match-recent-opponents.ts'
import { server } from '../mocks/server.ts'
import { it } from '../setupTests.ts'
import { startMatch } from './new-match/start-match.ts'

// Saving is the journal's (src/journal/commit-match.test.ts) and the draft is start-match.test.ts's;
// here Start match's save is a stand-in, so these tests see what the screen asks for and does.
vi.mock('./new-match/start-match.ts', () => ({ startMatch: vi.fn() }))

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

  describe('Start match', () => {
    const saved = 'c'.repeat(64)

    beforeEach(() => {
      vi.mocked(startMatch).mockReset()
      vi.mocked(startMatch).mockResolvedValue({ ok: true, matchId: saved })
    })

    // The screen with Otto as a recent opponent, and the whole app around it.
    async function renderWithOtto() {
      server.use(newMatchRecentOpponents.ok({ recent: [otto] }))
      return AppPage.render('/matches/new')
    }

    it('saves a match against no one, best of 5, unrated, when nothing is chosen', async ({ user }) => {
      const app = await renderWithOtto()
      await user.click(await app.newMatch.findStartMatch())
      expect(startMatch).toHaveBeenCalledWith({ opponent: null, bestOf: 5, rated: false })
    })

    it('saves the chosen opponent, format and Rated', async ({ user }) => {
      const app = await renderWithOtto()
      await user.click(await app.newMatch.findRecentOpponent(otto.username))
      await user.click(await app.newMatch.findFormat('Best of 3'))
      await user.click(await app.newMatch.findRated())
      await user.click(await app.newMatch.findStartMatch())
      expect(startMatch).toHaveBeenCalledWith({ opponent: otto.id, bestOf: 3, rated: true })
    })

    it('opens game 1 of the saved match', async ({ user }) => {
      const app = await renderWithOtto()
      await user.click(await app.newMatch.findStartMatch())
      await screen.findByRole('heading', { level: 1, name: 'Game 1' })
      expect(app.path).toBe(`/matches/${saved}/games/1/scores/new`)
    })

    it('saves once when pressed again while it saves', async ({ user }) => {
      let finish: (started: { ok: true; matchId: string }) => void = () => {}
      vi.mocked(startMatch).mockReturnValue(new Promise((resolve) => (finish = resolve)))
      const app = await renderWithOtto()
      await user.click(await app.newMatch.findStartMatch())
      await user.click(await app.newMatch.findStartMatch())
      finish({ ok: true, matchId: saved })
      expect(startMatch).toHaveBeenCalledTimes(1)
    })

    describe('when the match could not be saved', () => {
      beforeEach(() => {
        vi.mocked(startMatch).mockResolvedValueOnce({ ok: false, reason: 'storage-unavailable' })
      })

      it('says so', async ({ user }) => {
        const app = await renderWithOtto()
        await user.click(await app.newMatch.findStartMatch())
        expect(await app.newMatch.findSaveFailed()).toBeInTheDocument()
      })

      it('stays on New match', async ({ user }) => {
        const app = await renderWithOtto()
        await user.click(await app.newMatch.findStartMatch())
        await app.newMatch.findSaveFailed()
        expect(app.path).toBe('/matches/new')
      })

      it('saves the same match again on Try again', async ({ user }) => {
        const app = await renderWithOtto()
        await user.click(await app.newMatch.findRecentOpponent(otto.username))
        await user.click(await app.newMatch.findStartMatch())
        await user.click(await app.newMatch.findTryAgainSaving())
        expect(startMatch).toHaveBeenLastCalledWith({ opponent: otto.id, bestOf: 5, rated: false })
      })

      it('opens game 1 once Try again saves it', async ({ user }) => {
        const app = await renderWithOtto()
        await user.click(await app.newMatch.findStartMatch())
        await user.click(await app.newMatch.findTryAgainSaving())
        await screen.findByRole('heading', { level: 1, name: 'Game 1' })
        expect(app.path).toBe(`/matches/${saved}/games/1/scores/new`)
      })
    })
  })
})
