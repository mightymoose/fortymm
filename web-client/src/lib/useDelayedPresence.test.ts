import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDelayedPresence } from './useDelayedPresence.ts'

// The hook with its defaults (200ms before it shows, then at least 1s), starting inactive.
function presence() {
  const hook = renderHook(({ active }) => useDelayedPresence(active), {
    initialProps: { active: false },
  })
  return {
    set: (active: boolean) => hook.rerender({ active }),
    shown: () => hook.result.current,
  }
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

describe('useDelayedPresence', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not show at once', () => {
    const p = presence()
    p.set(true)
    expect(p.shown()).toBe(false)
  })

  it('does not show before 200ms', () => {
    const p = presence()
    p.set(true)
    wait(199)
    expect(p.shown()).toBe(false)
  })

  it('shows at 200ms', () => {
    const p = presence()
    p.set(true)
    wait(200)
    expect(p.shown()).toBe(true)
  })

  it('never shows something that ends within 200ms', () => {
    const p = presence()
    p.set(true)
    wait(150)
    p.set(false)
    wait(5000)
    expect(p.shown()).toBe(false)
  })

  it('starts its 200ms again after something brief has ended', () => {
    const p = presence()
    p.set(true)
    wait(150)
    p.set(false)
    p.set(true)
    wait(150)
    expect(p.shown()).toBe(false)
  })

  it('stays shown for 1s after it ends soon after showing', () => {
    const p = presence()
    p.set(true)
    wait(200)
    p.set(false)
    wait(999)
    expect(p.shown()).toBe(true)
  })

  it('goes 1s after it showed', () => {
    const p = presence()
    p.set(true)
    wait(200)
    p.set(false)
    wait(1000)
    expect(p.shown()).toBe(false)
  })

  it('stays shown while still active past 1s', () => {
    const p = presence()
    p.set(true)
    wait(5000)
    expect(p.shown()).toBe(true)
  })

  it('goes at once when it ends after 1s shown', () => {
    const p = presence()
    p.set(true)
    wait(1500)
    p.set(false)
    wait(0)
    expect(p.shown()).toBe(false)
  })

  it('stays shown when it starts again within its 1s', () => {
    const p = presence()
    p.set(true)
    wait(200)
    p.set(false)
    wait(500)
    p.set(true)
    wait(2000)
    expect(p.shown()).toBe(true)
  })
})
