/**
 * The dashboard's Units box and the shared date filter.
 *
 * A unit's income and result are worked out per calendar month (its ledger),
 * so whatever the filter says, the box shows the whole months it touches:
 * "Last 7 days" on 3 January is December and January. These helpers turn the
 * filter's date windows into runs of months and say so in words. Pure: used
 * in the browser and on the server.
 */

export interface MonthRun {
  /** YYYY-MM, first month of the run. */
  from: string
  /** YYYY-MM, last month of the run (may equal `from`). */
  to: string
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const SHORT = NAMES.map(n => n.slice(0, 3))

/** Most months one read may cover (five years), and most separate runs. */
export const MAX_SPAN_MONTHS = 60
export const MAX_RUNS = 12

const index = (k: string) => Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1
const key = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`

/** Date windows (oldest first or not) → runs of months, merged where they touch or overlap. */
export function monthRunsOfWindows(windows: readonly { from: string; to: string }[] | null | undefined): MonthRun[] | null {
  if (!windows || windows.length === 0) return null
  const spans = windows
    .filter(w => DAY.test(w.from) && DAY.test(w.to))
    .map(w => {
      const a = index(w.from.slice(0, 7)), b = index(w.to.slice(0, 7))
      return a <= b ? [a, b] as const : [b, a] as const
    })
    .sort((x, y) => x[0] - y[0])
  if (spans.length === 0) return null
  const out: [number, number][] = []
  for (const [a, b] of spans) {
    const last = out[out.length - 1]
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out.map(([a, b]) => ({ from: key(a), to: key(b) }))
}

/** True when every window starts on the 1st and ends on the last day of a month. */
export function coversWholeMonths(windows: readonly { from: string; to: string }[] | null | undefined): boolean {
  if (!windows) return true
  return windows.every(w => {
    if (!DAY.test(w.from) || !DAY.test(w.to)) return false
    const [y, m] = w.to.split('-').map(Number)
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return w.from.endsWith('-01') && Number(w.to.slice(8, 10)) === lastDay
  })
}

/** What came from the browser, checked: null when it is not a usable set of runs. */
export function cleanMonthRuns(raw: unknown): MonthRun[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RUNS) return null
  const runs: MonthRun[] = []
  let total = 0
  for (const r of raw) {
    const from = (r as MonthRun | null)?.from, to = (r as MonthRun | null)?.to
    if (typeof from !== 'string' || typeof to !== 'string' || !MONTH.test(from) || !MONTH.test(to) || from > to) return null
    total += index(to) - index(from) + 1
    runs.push({ from, to })
  }
  if (total > MAX_SPAN_MONTHS) return null
  return runs.sort((a, b) => a.from.localeCompare(b.from))
}

/** "January 2027", "Oct – Dec 2026", "Nov 2026 – Jan 2027", "Oct 2026, Dec 2026". */
export function monthRunsLabel(runs: readonly MonthRun[] | null): string {
  if (!runs || runs.length === 0) return 'All time'
  const year = (k: string) => k.slice(0, 4)
  const short = (k: string) => SHORT[Number(k.slice(5, 7)) - 1]
  if (runs.length === 1 && runs[0].from === runs[0].to) return `${NAMES[Number(runs[0].from.slice(5, 7)) - 1]} ${year(runs[0].from)}`
  return runs.map(r => {
    if (r.from === r.to) return `${short(r.from)} ${year(r.from)}`
    return year(r.from) === year(r.to) ? `${short(r.from)} – ${short(r.to)} ${year(r.to)}` : `${short(r.from)} ${year(r.from)} – ${short(r.to)} ${year(r.to)}`
  }).join(', ')
}
