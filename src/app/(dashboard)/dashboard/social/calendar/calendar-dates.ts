/**
 * Dates for the publishing calendar, on India's calendar.
 *
 * The server runs on UTC and the people using this are in India. Read on UTC,
 * a post set for 1 January 2 AM sat in December's page on the 31st, and from
 * midnight to 5:30 AM on the 1st the page opened on the month before.
 * Client-safe: no I/O.
 */

import { toISODate } from '@/lib/utils/local-date'

const pad2 = (n: number) => String(n).padStart(2, '0')

/** The instants a month starts and ends at, India time (UTC+5:30, no daylight saving). */
export function monthWindow(year: number, month: number): { start: Date; end: Date } {
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 }
  return {
    start: new Date(`${year}-${pad2(month)}-01T00:00:00+05:30`),
    end: new Date(`${next.y}-${pad2(next.m)}-01T00:00:00+05:30`),
  }
}

/** The year, month (1-12) and day an instant falls on in India. */
export function calendarDay(at: Date): { year: number; month: number; day: number } {
  const [year, month, day] = toISODate(at).split('-').map(Number)
  return { year, month, day }
}

/** Not yet on their way: listed whatever month is open, dated or not (as they always were). */
export const OPEN_STATUSES = ['draft', 'awaiting_approval', 'changes_requested', 'approved'] as const

/**
 * Listed when they have no date at all: a "Publish now" that failed, is
 * still going, or went back to wait. Without this they are on no screen.
 */
export const UNDATED_ONLY_STATUSES = ['scheduled', 'publishing', 'failed', 'needs_review', 'manual_required'] as const

/** Every status a post without a date can be shown under "Unscheduled" with. */
export const UNDATED_STATUSES: readonly string[] = [...OPEN_STATUSES, ...UNDATED_ONLY_STATUSES]
