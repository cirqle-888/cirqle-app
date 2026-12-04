import { describe, it, expect } from 'vitest'
import { parseQuietHours, hourInQuiet, hourIn, inQuietHours, nextQuietEnd, DEFAULT_QUIET, hourLabel } from './quiet-hours'

describe('quiet hours', () => {
  it('reads the setting and falls back sensibly', () => {
    expect(parseQuietHours(undefined)).toEqual(DEFAULT_QUIET)
    expect(parseQuietHours('22-7')).toEqual({ start: 22, end: 7 })
    expect(parseQuietHours('off')).toBeNull()
    expect(parseQuietHours('nonsense')).toEqual(DEFAULT_QUIET)
    expect(parseQuietHours('9-9')).toEqual(DEFAULT_QUIET)
  })
  it('handles a window that crosses midnight and one that does not', () => {
    expect(hourInQuiet(23, { start: 21, end: 8 })).toBe(true)
    expect(hourInQuiet(3, { start: 21, end: 8 })).toBe(true)
    expect(hourInQuiet(8, { start: 21, end: 8 })).toBe(false)
    expect(hourInQuiet(12, { start: 21, end: 8 })).toBe(false)
    expect(hourInQuiet(14, { start: 13, end: 15 })).toBe(true)
    expect(hourInQuiet(16, { start: 13, end: 15 })).toBe(false)
  })
  it('tells the hour in the team time zone', () => {
    // 18:30 UTC is 00:00 in Kolkata.
    expect(hourIn(new Date('2026-12-03T18:30:00Z'), 'Asia/Kolkata')).toBe(0)
    expect(hourIn(new Date('2026-12-03T06:30:00Z'), 'Asia/Kolkata')).toBe(12)
  })
  it('is quiet at midnight Kolkata and not at noon, unless switched off', () => {
    const env = { CHAT_TIMEZONE: 'Asia/Kolkata' } as NodeJS.ProcessEnv
    expect(inQuietHours(new Date('2026-12-03T18:30:00Z'), env)).toBe(true)
    expect(inQuietHours(new Date('2026-12-03T06:30:00Z'), env)).toBe(false)
    expect(inQuietHours(new Date('2026-12-03T18:30:00Z'), { ...env, CHAT_QUIET_HOURS: 'off' })).toBe(false)
  })
  it('offers the coming morning', () => {
    const late = new Date(2026, 11, 3, 23, 15)
    expect(nextQuietEnd(late).getTime()).toBe(new Date(2026, 11, 4, 8, 0).getTime())
    const early = new Date(2026, 11, 4, 2, 0)
    expect(nextQuietEnd(early).getTime()).toBe(new Date(2026, 11, 4, 8, 0).getTime())
  })
})

describe('hourLabel', () => {
  it('says the hour plainly', () => {
    expect(hourLabel(8)).toBe('8 am')
    expect(hourLabel(0)).toBe('12 am')
    expect(hourLabel(12)).toBe('12 pm')
    expect(hourLabel(21)).toBe('9 pm')
  })
})
