import { expect, test } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DevicePage } from './device.page.ts'

// The hello at landing (src/journal/hello.ts), in the real app: a new device saves one, a reload
// saves none, and many tabs landing at once save one between them. Each test has a fresh browser
// context: a new device. Signing needs WebCrypto, so this spec runs in a secure context
// (playwright.config.ts).

test('landing on a new device saves a hello', async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  expect(await device.findHelloMark()).toMatchObject({ hello: 'saved' })
})

test('landing again finds the hello already saved', async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  await device.findHelloMark()
  await device.reload()
  expect(await device.findHelloMark()).toEqual({ hello: 'already-saved' })
})

test('landing again leaves one entry in the journal', async ({ page }) => {
  const device = new DevicePage(page)
  await device.goto()
  await device.findHelloMark()
  await device.reload()
  expect(await device.findJournalLength()).toBe(1)
})

for (let run = 1; run <= 20; run++) {
  test.describe(`five tabs landing at once on a new device, run ${run}`, () => {
    test('save one hello between them', async ({ context }) => {
      const devices = await Promise.all(
        Array.from({ length: 5 }, async () => new DevicePage(await context.newPage())),
      )
      await Promise.all(devices.map((device) => device.goto()))
      const marks = await Promise.all(devices.map((device) => device.findHelloMark()))
      expect(marks.filter((mark) => mark.hello === 'saved')).toHaveLength(1)
    })

    test('leave one entry in the journal', async ({ context }) => {
      const devices = await Promise.all(
        Array.from({ length: 5 }, async () => new DevicePage(await context.newPage())),
      )
      await Promise.all(devices.map((device) => device.goto()))
      await Promise.all(devices.map((device) => device.findHelloMark()))
      expect(await devices[0]!.findJournalLength()).toBe(1)
    })

    test('make one key between them', async ({ context }) => {
      const devices = await Promise.all(
        Array.from({ length: 5 }, async () => new DevicePage(await context.newPage())),
      )
      await Promise.all(devices.map((device) => device.goto()))
      const marks = await Promise.all(devices.map((device) => device.findDeviceKeyMark()))
      expect(marks.filter((mark) => mark.ok && mark.outcome === 'made')).toHaveLength(1)
    })
  })
}

// A hello is never required: when it cannot be made, the app still opens.
test('with no Web Locks, the app still opens', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withoutWebLocks()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await expect(layout.brand).toBeVisible()
})

test('with no Web Locks, the hello says why there is none', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withoutWebLocks()
  await device.goto()
  expect(await device.findHelloMark()).toEqual({ hello: 'failed', reason: 'locks-unavailable' })
})

test('with the core not loading, the app still opens', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withoutCore()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await expect(layout.brand).toBeVisible()
})

test('with the core not loading, the device key is still made', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withoutCore()
  await device.goto()
  expect(await device.findDeviceKeyMark()).toEqual({ ok: true, outcome: 'made' })
})

test('with the core not loading, the hello says why there is none', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withoutCore()
  await device.goto()
  expect(await device.findHelloMark()).toEqual({ hello: 'failed', reason: 'core-unavailable' })
})

test('with a full disk, the app still opens', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withFullJournal()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  await expect(layout.brand).toBeVisible()
})

test('with a full disk, the hello says why there is none', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withFullJournal()
  await device.goto()
  expect(await device.findHelloMark()).toEqual({ hello: 'failed', reason: 'storage-full' })
})

test('with a full disk, the device key is still made', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withFullJournal()
  await device.goto()
  expect(await device.findDeviceKeyMark()).toEqual({ ok: true, outcome: 'made' })
})

test('with a full disk, the username still shows', async ({ page }) => {
  const device = new DevicePage(page)
  await device.withFullJournal()
  const layout = new AppLayoutPage(page)
  await layout.gotoOnDesktop()
  expect(await layout.findUsername()).toMatch(/^[a-z]+-[a-z]+-[0-9bcdfghjkmnpqrstvwxz]{4}$/)
})
