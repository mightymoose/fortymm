import { describe, expect, it } from 'vitest'
import { initialsOf } from './initials.ts'

describe('initialsOf', () => {
  it('takes the first letters of a generated username’s two words', () => {
    expect(initialsOf('agile-meerkat-4b8z')).toBe('AM')
  })

  it('splits a chosen username at dots', () => {
    expect(initialsOf('lin.chen')).toBe('LC')
  })

  it('splits a chosen username at underscores', () => {
    expect(initialsOf('meera_p')).toBe('MP')
  })

  it('takes the first two letters of a one-word username', () => {
    expect(initialsOf('dkowalski')).toBe('DK')
  })
})
