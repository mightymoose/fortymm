import { describe, expect, it } from 'vitest'
import { findIgnoringCase } from './find-ignoring-case.ts'

describe('findIgnoringCase', () => {
  it('finds the part inside the text', () => {
    expect(findIgnoringCase('james.mercer', 'me')).toEqual({ start: 2, end: 4 })
  })

  it('ignores case', () => {
    expect(findIgnoringCase('Meera_P', 'mE')).toEqual({ start: 0, end: 2 })
  })

  it('finds the first place only', () => {
    expect(findIgnoringCase('memento', 'me')).toEqual({ start: 0, end: 2 })
  })

  it('reads the part literally, not as a pattern', () => {
    expect(findIgnoringCase('jamesXmercer', '.')).toBeUndefined()
  })

  it('finds nothing for an empty part', () => {
    expect(findIgnoringCase('meera_p', '')).toBeUndefined()
  })

  it('finds nothing that isn’t there', () => {
    expect(findIgnoringCase('meera_p', 'zzq')).toBeUndefined()
  })
})
