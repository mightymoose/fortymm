import { onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followBrowserOnline } from './follow-browser-online.ts'

describe('followBrowserOnline', () => {
  afterEach(() => vi.restoreAllMocks())

  it('starts offline when the browser already is', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    followBrowserOnline()
    expect(onlineManager.isOnline()).toBe(false)
  })

  it('goes online when the browser says so', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    followBrowserOnline()
    window.dispatchEvent(new Event('online'))
    expect(onlineManager.isOnline()).toBe(true)
  })
})
