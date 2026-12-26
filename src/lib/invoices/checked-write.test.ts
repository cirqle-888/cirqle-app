import { describe, expect, it } from 'vitest'
import { readFailure, writeFailure } from './checked-write'

describe('writeFailure', () => {
  it('passes a write that changed a row', () => {
    expect(writeFailure({ data: [{ id: 'i-1' }], error: null }, 'the due date')).toBeNull()
  })

  it('names an error', () => {
    const why = writeFailure({ data: null, error: { message: 'connection reset' } }, 'the due date')
    expect(why).toBe('Could not save the due date: connection reset. Nothing was changed.')
  })

  it('treats "no error and no row" as not saved', () => {
    // What the table answers to a person who may not edit invoices.
    for (const data of [[], null, undefined]) {
      const why = writeFailure({ data, error: null }, 'the due date')
      expect(why).toContain('Could not save the due date')
      expect(why).toContain('nothing was changed')
      expect(why).toContain('permission')
    }
  })

  it('lets a write that may change no row pass without rows', () => {
    expect(writeFailure({ data: [], error: null }, 'the lines', false)).toBeNull()
    expect(writeFailure({ data: [], error: { message: 'boom' } }, 'the lines', false)).toContain('boom')
  })

  it('still says something when the error has no text', () => {
    expect(writeFailure({ error: {} }, 'the rate')).toBe('Could not save the rate: the save failed. Nothing was changed.')
  })
})

describe('readFailure', () => {
  it('is null for a read that worked, even an empty one', () => {
    expect(readFailure({ error: null }, 'the edit history')).toBeNull()
    expect(readFailure({}, 'the edit history')).toBeNull()
  })

  it('names a failed read', () => {
    expect(readFailure({ error: { message: 'timeout' } }, 'the edit history')).toBe('Could not load the edit history: timeout.')
    expect(readFailure({ error: {} }, 'the edit history')).toBe('Could not load the edit history: the read failed.')
  })
})
