import { describe, expect, it } from 'vitest'
import { barsFrom, clockOf, dayLabel, levelOf, sameDay } from '../src/ui/format'

describe('what a voice note shows', () => {
  it('a length reads as minutes and seconds', () => {
    expect(clockOf(0)).toBe('0:00')
    expect(clockOf(7.9)).toBe('0:07')
    expect(clockOf(92)).toBe('1:32')
    expect(clockOf(-3)).toBe('0:00')
  })
  it('any number of levels becomes a fixed number of bars, each the loudest of its stretch', () => {
    expect(barsFrom([0.1, 0.9, 0.2, 0.4], 2)).toEqual([0.9, 0.4])
    expect(barsFrom([0.5], 3)).toEqual([0.5, 0.5, 0.5])
    expect(barsFrom([], 4)).toEqual([0.08, 0.08, 0.08, 0.08])
    // Never taller than the bubble, never invisible.
    expect(barsFrom([7, 0], 2)).toEqual([1, 0.08])
  })
  it('a microphone level becomes a height: silence is nothing, the loudest is full', () => {
    expect(levelOf(0)).toBe(1)
    expect(levelOf(-25)).toBe(0.5)
    expect(levelOf(-160)).toBe(0)
    expect(levelOf(undefined)).toBe(0)
    expect(levelOf(Number.NEGATIVE_INFINITY)).toBe(0)
  })
})

describe('the day between messages', () => {
  const now = new Date(2026, 11, 23, 10, 0)
  it('says Today and Yesterday, then the date', () => {
    expect(dayLabel(new Date(2026, 11, 23, 0, 5).toISOString(), now)).toBe('Today')
    expect(dayLabel(new Date(2026, 11, 22, 23, 55).toISOString(), now)).toBe('Yesterday')
    expect(dayLabel(new Date(2026, 11, 1, 9, 0).toISOString(), now)).toMatch(/1/)
    expect(dayLabel(new Date(2025, 11, 1, 9, 0).toISOString(), now)).toMatch(/2025/)
  })
  it('two messages a minute apart across midnight are on different days', () => {
    expect(sameDay(new Date(2026, 11, 22, 23, 59).toISOString(), new Date(2026, 11, 23, 0, 0).toISOString())).toBe(false)
    expect(sameDay(new Date(2026, 11, 23, 0, 0).toISOString(), new Date(2026, 11, 23, 23, 0).toISOString())).toBe(true)
  })
})
