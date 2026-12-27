import { describe, expect, it } from 'vitest'
import { OPEN_STATUSES, UNDATED_ONLY_STATUSES, UNDATED_STATUSES, calendarDay, monthWindow } from './calendar-dates'

describe('the publishing calendar runs on India’s calendar', () => {
  it('a month starts and ends at midnight in India, not in UTC', () => {
    const jan = monthWindow(2027, 1)
    expect(jan.start.toISOString()).toBe('2026-12-31T18:30:00.000Z')
    expect(jan.end.toISOString()).toBe('2027-01-31T18:30:00.000Z')
    const dec = monthWindow(2026, 12)
    expect(dec.start.toISOString()).toBe('2026-11-30T18:30:00.000Z')
    expect(dec.end.toISOString()).toBe(jan.start.toISOString())
    // Leap February.
    expect(monthWindow(2028, 2).end.getTime() - monthWindow(2028, 2).start.getTime()).toBe(29 * 86400000)
  })

  it('a post set for 1 January 2 AM in India is on the 1st of January', () => {
    // 2 AM IST on 1 Jan is 8:30 PM UTC on 31 Dec: read on UTC it sat in December, on the 31st.
    const at = new Date('2026-12-31T20:30:00.000Z')
    expect(calendarDay(at)).toEqual({ year: 2027, month: 1, day: 1 })
    const jan = monthWindow(2027, 1)
    expect(at >= jan.start && at < jan.end).toBe(true)
    const dec = monthWindow(2026, 12)
    expect(at >= dec.start && at < dec.end).toBe(false)
  })

  it('the daily job’s time of day stays on the same day either way', () => {
    expect(calendarDay(new Date('2026-12-27T06:30:00.000Z'))).toEqual({ year: 2026, month: 12, day: 27 })
    expect(calendarDay(new Date('2026-12-27T18:29:59.000Z'))).toEqual({ year: 2026, month: 12, day: 27 })
    expect(calendarDay(new Date('2026-12-27T18:30:00.000Z'))).toEqual({ year: 2026, month: 12, day: 28 })
  })

  it('every status a post can wait in without a date is listed, and done ones are not', () => {
    expect([...OPEN_STATUSES]).toEqual(['draft', 'awaiting_approval', 'changes_requested', 'approved'])
    expect([...UNDATED_ONLY_STATUSES]).toEqual(['scheduled', 'publishing', 'failed', 'needs_review', 'manual_required'])
    expect(UNDATED_STATUSES).toEqual([...OPEN_STATUSES, ...UNDATED_ONLY_STATUSES])
    expect(UNDATED_STATUSES).not.toContain('published')
    expect(UNDATED_STATUSES).not.toContain('cancelled')
  })
})
