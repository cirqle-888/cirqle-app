/**
 * Month lock for the cash book.
 *
 * Locking a month on Finance → Months closes its books: the profit snapshot is
 * frozen, so the cash book behind it must not change either, or the Cash Book,
 * Company P&L and bank figures for that month stop matching the frozen profit.
 * Every cash book writer calls `cashbookLockError` with the entry dates it is
 * about to add, change or delete (on an edit: the old AND the new date).
 *
 * Only an explicit `period_locks` row counts here. Paid payroll finalises a
 * month for payroll purposes, but cash for that month still arrives later.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

export interface PeriodLock { month: number; year: number }

/** The locked months (as "YYYY-MM") that any of these dates fall in. Pure. */
export function lockedMonthsIn(dates: (string | null | undefined)[], locks: PeriodLock[]): string[] {
  const locked = new Set(locks.map(l => `${l.year}-${String(l.month).padStart(2, '0')}`))
  const hits = new Set<string>()
  for (const d of dates) {
    const ym = typeof d === 'string' ? d.slice(0, 7) : ''
    if (/^\d{4}-\d{2}$/.test(ym) && locked.has(ym)) hits.add(ym)
  }
  return [...hits].sort()
}

/** "2026-11" → "November 2026". */
function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return `${MONTHS[m - 1] ?? ym} ${y}`
}

/**
 * Locked periods for these years. `null` when the read failed (callers fail
 * closed); an empty list when the lock table does not exist yet.
 */
export async function fetchPeriodLocks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  years: number[],
): Promise<PeriodLock[] | null> {
  if (years.length === 0) return []
  const { data, error } = await admin.from('period_locks').select('month, year').in('year', years)
  if (error) {
    const code = (error as { code?: string }).code ?? ''
    if (code === 'PGRST205' || code === '42P01' || /does not exist/i.test(error.message ?? '')) return []
    return null
  }
  return (data ?? []) as PeriodLock[]
}

/** Distinct years of these dates. */
export function yearsOf(dates: (string | null | undefined)[]): number[] {
  return [...new Set(dates
    .map(d => (typeof d === 'string' ? Number(d.slice(0, 4)) : NaN))
    .filter(y => Number.isFinite(y) && y > 0))]
}

/**
 * An error message when any date falls in a locked month, else null.
 * Fails closed on a read error (a missing table is not a lock).
 */
export async function cashbookLockError(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  dates: (string | null | undefined)[],
): Promise<string | null> {
  const locks = await fetchPeriodLocks(admin, yearsOf(dates))
  if (locks === null) return 'Could not check whether the month is locked — please try again.'
  const hits = lockedMonthsIn(dates, locks)
  if (hits.length === 0) return null
  return `${hits.map(monthLabel).join(', ')} ${hits.length === 1 ? 'is' : 'are'} locked. Reopen the month on Finance → Months before changing its cash book.`
}
