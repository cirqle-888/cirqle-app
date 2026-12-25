/**
 * Recurrence arithmetic on plain calendar dates.
 *
 * No "now" is involved — this answers "given the date X, what is the next
 * occurrence?" — so the answer must not depend on any timezone at all, the
 * business one included. Anchoring in UTC and reading back in UTC makes the
 * arithmetic a pure `YYYY-MM-DD → YYYY-MM-DD` function.
 *
 * The previous version parsed `X + 'T00:00:00'` (LOCAL midnight) and then
 * serialised through UTC, which round-tripped only because the server happened
 * to run at UTC. Anywhere east of Greenwich it returned the day BEFORE each
 * occurrence, so every recurring task and cashbook entry would have drifted a
 * day earlier on each generation.
 */

/** The repeat intervals a task can have: the ones the task form and the importer offer. */
export const RECURRING_INTERVAL_VALUES = ['daily', 'weekly', 'biweekly', 'monthly'] as const
export type RecurringInterval = (typeof RECURRING_INTERVAL_VALUES)[number]

export function isRecurringInterval(value: unknown): value is RecurringInterval {
  return typeof value === 'string' && (RECURRING_INTERVAL_VALUES as readonly string[]).includes(value)
}

/**
 * Given a task with is_recurring=true, calculate the next occurrence date.
 *
 * Monthly steps land on `anchorDay` (the series' original day of month,
 * default: this date's day), clamped to the month's last day — so a series
 * started on the 31st runs 31 Aug → 30 Sep → 31 Oct and never skips a month.
 *
 * An interval that is not one of RECURRING_INTERVAL_VALUES throws. It used to
 * hand the same date back, which is no "next" at all: a caller walking forward
 * from it never moves. Check with isRecurringInterval first.
 */
export function getNextOccurrence(taskDate: string, interval: string, anchorDay?: number): string {
  const d = new Date(taskDate + 'T00:00:00Z')
  switch (interval) {
    case 'daily':     d.setUTCDate(d.getUTCDate() + 1); break
    case 'weekly':    d.setUTCDate(d.getUTCDate() + 7); break
    case 'biweekly':  d.setUTCDate(d.getUTCDate() + 14); break
    case 'monthly': {
      const day = anchorDay ?? d.getUTCDate()
      const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1
      const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
      d.setUTCDate(1)
      d.setUTCMonth(m)
      d.setUTCDate(Math.min(day, lastDay))
      break
    }
    default:
      throw new Error(`Unknown repeat interval "${interval}"`)
  }
  return d.toISOString().slice(0, 10)
}

export function shouldGenerateNext(task: { recurring_end_date?: string | null }, nextDate: string): boolean {
  if (!task.recurring_end_date) return true
  return nextDate <= task.recurring_end_date
}
