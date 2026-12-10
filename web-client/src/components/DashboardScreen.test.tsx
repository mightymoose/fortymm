import { afterEach, beforeEach, describe, expect, vi } from 'vitest'
import { AppPage } from '../App.page.tsx'
import { whoami, type Identity } from '../device/whoami.ts'
import { it } from '../setupTests.ts'

// jsdom has no IndexedDB or Web Locks, so the device's identity is stood in for here; the real
// one, from a real key, is shown in the browser (e2e/dashboard.spec.ts).
vi.mock('../device/whoami.ts')

const identity: Identity = {
  accountId: 'ab'.repeat(32),
  playerId: 'cd'.repeat(32),
  username: 'agile-meerkat-4b8z',
  usernameConfirmed: false,
  account: 'guest',
}

beforeEach(() => {
  vi.mocked(whoami).mockResolvedValue({ ok: true, identity })
})

afterEach(() => {
  vi.mocked(whoami).mockReset()
})

describe('DashboardScreen', () => {
  describe('the welcome', () => {
    it('starts a new match', async ({ user }) => {
      const app = await AppPage.render('/')
      await user.click(await app.dashboard.findWelcomeLink('New match'))
      expect(await app.newMatch.findHeading()).toBeInTheDocument()
    })

    it('browses matches', async ({ user }) => {
      const app = await AppPage.render('/')
      await user.click(await app.dashboard.findWelcomeLink('Browse matches'))
      expect(await app.matches.findHeading()).toBeInTheDocument()
    })
  })

  describe('the note about the picked name', () => {
    it('names the name picked for a guest', async () => {
      const app = await AppPage.render('/')
      expect(await app.dashboard.findGeneratedNameNote()).toHaveTextContent(
        'We picked a name to get you started: agile-meerkat-4b8z. Change your name',
      )
    })

    it('goes to settings to change the name', async ({ user }) => {
      const app = await AppPage.render('/')
      await user.click(await app.dashboard.findChangeNameLink())
      expect(await app.settings.findHeading()).toBeInTheDocument()
    })

    it('is not shown when the device has no identity', async () => {
      vi.mocked(whoami).mockResolvedValue({ ok: false, reason: 'storage-unavailable' })
      const app = await AppPage.render('/')
      expect(await app.dashboard.queryGeneratedNameNoteOnceSettled()).toBeNull()
    })
  })
})
