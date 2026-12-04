import { describe, expect, it } from 'vitest'
import { CLEAR_UNDO_DAYS, canUndoClear, clearUndoUntil, isCleared } from './clear-chat'

describe('clear chat', () => {
  const at = '2026-12-04T10:00:00.000Z'
  it('can be undone for the set number of days', () => {
    expect(clearUndoUntil(at)?.toISOString()).toBe(new Date(Date.parse(at) + CLEAR_UNDO_DAYS * 86_400_000).toISOString())
    expect(canUndoClear(at, Date.parse(at) + 86_400_000)).toBe(true)
    expect(canUndoClear(at, Date.parse(at) + (CLEAR_UNDO_DAYS + 1) * 86_400_000)).toBe(false)
    expect(canUndoClear(null)).toBe(false)
  })
  it('hides messages up to the clear, never after', () => {
    expect(isCleared('2026-12-04T09:59:59.000Z', at)).toBe(true)
    expect(isCleared(at, at)).toBe(true)
    expect(isCleared('2026-12-04T10:00:01.000Z', at)).toBe(false)
    expect(isCleared('2026-12-04T09:00:00.000Z', null)).toBe(false)
  })
})
