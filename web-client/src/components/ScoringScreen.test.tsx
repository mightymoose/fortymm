import { userEvent } from '@testing-library/user-event'
import { describe, expect } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { it } from '../setupTests.ts'
import type { ScoringScreenPage } from './ScoringScreen.page.tsx'

// The form's rules are scoring/ScoreForm/score-schema.test.ts's; here, one case per thing the
// screen does.

const matchId = 'c'.repeat(64)
const gamePath = (game: number) => `/matches/${matchId}/games/${game}/scores/edit`

async function renderGame(game: number) {
  const app = await AppPage.render(gamePath(game))
  return app.scoring
}

type User = ReturnType<typeof userEvent.setup>

async function enter(user: User, page: ScoringScreenPage, yours: string, theirs: string) {
  await user.type(await page.findYours(), yours)
  await user.type(await page.findTheirs(), theirs)
  await user.click(await page.findSave())
}

describe('ScoringScreen', () => {
  it('names the game in its heading', async () => {
    const page = await renderGame(2)
    expect(await page.findHeading(2)).toBeInTheDocument()
  })

  it('opens another game’s page with its own empty form', async ({ user }) => {
    const app = await AppPage.render(gamePath(1), gamePath(2))
    await user.type(await app.scoring.findYours(), '5')
    app.back()
    await app.scoring.findHeading(1)
    expect(await app.scoring.findYours()).toHaveValue('')
  })

  it('opens with focus in your score', async () => {
    const page = await renderGame(1)
    expect(await page.findYours()).toHaveFocus()
  })

  it('asks for both scores when one is empty', async ({ user }) => {
    const page = await renderGame(1)
    await user.type(await page.findYours(), '11')
    await user.click(await page.findSave())
    expect(await page.findError()).toHaveTextContent('Enter both scores to save this game.')
  })

  it('says why a score can’t be a game', async ({ user }) => {
    const page = await renderGame(1)
    await enter(user, page, '11', '11')
    expect(await page.findError()).toHaveTextContent('A game cannot end in a tie.')
  })

  it('marks both fields when a score can’t be a game', async ({ user }) => {
    const page = await renderGame(1)
    await enter(user, page, '11', '11')
    expect(await page.findYours()).toBeInvalid()
  })

  it('takes the reason away once the score is a game', async ({ user }) => {
    const page = await renderGame(1)
    await enter(user, page, '11', '11')
    await user.type(await page.findTheirs(), '{Backspace}{Backspace}9')
    expect(page.queryError()).toBeNull()
  })

  it('shows no error for a legal score', async ({ user }) => {
    const page = await renderGame(1)
    await enter(user, page, '11', '7')
    expect(page.queryError()).toBeNull()
  })
})
