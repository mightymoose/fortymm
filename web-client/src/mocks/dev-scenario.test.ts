import { describe, expect, it } from 'vitest'
import { parseScenario } from './dev-scenario.ts'

describe('parseScenario', () => {
  it('picks the named scenario', () => {
    expect(parseScenario('next-page-error')).toBe('next-page-error')
  })

  it('falls back to ok for an unknown name', () => {
    expect(parseScenario('offline-ish')).toBe('ok')
  })

  it('falls back to ok for an empty name', () => {
    expect(parseScenario('')).toBe('ok')
  })

  it('falls back to ok with no name', () => {
    expect(parseScenario(null)).toBe('ok')
  })
})
