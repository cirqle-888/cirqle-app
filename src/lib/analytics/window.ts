import type { DateFilterValue } from '@/components/ui/date-filter'
import type { DateWindow } from './view'

/**
 * The date filter, expressed as a plain window.
 *
 * `matchesDateFilter` answers "is this date in the filter" one date at a time,
 * which is all a row-by-row scan ever needed. Day and month aggregates need
 * the same question asked once, as a range — so this turns the filter into its
 * bounds, and the aggregate view does the rest.
 *
 * Returns null for "no filter", meaning the whole window.
 */
export function dateFilterWindow(filter: DateFilterValue): DateWindow | null {
  if (!filter) return null
  const d = (date: Date) => date.toISOString().slice(0, 10)
  const today = new Date()
  today.setHours(12, 0, 0, 0)

  const daysAgo = (n: number) => {
    const x = new Date(today)
    x.setDate(x.getDate() - n)
    return x
  }
  const monthBounds = (year: number, month0: number): DateWindow => ({
    from: `${year}-${String(month0 + 1).padStart(2, '0')}-01`,
    to: d(new Date(Date.UTC(year, month0 + 1, 0))),
  })

  switch (filter.type) {
    case 'today':     return { from: d(today), to: d(today) }
    case 'yesterday': return { from: d(daysAgo(1)), to: d(daysAgo(1)) }
    case 'last7':     return { from: d(daysAgo(6)), to: d(today) }
    case 'last30':    return { from: d(daysAgo(29)), to: d(today) }
    case 'thisMonth': return monthBounds(today.getFullYear(), today.getMonth())
    case 'lastMonth': {
      const m = today.getMonth() - 1
      return m < 0 ? monthBounds(today.getFullYear() - 1, 11) : monthBounds(today.getFullYear(), m)
    }
    case 'month':     return monthBounds(filter.year, filter.month)
    case 'months': {
      // The outer bounds. Callers that add up totals should use
      // dateFilterWindows, which leaves out months in between not ticked.
      const w = dateFilterWindows(filter)
      return w && w.length ? { from: w[0].from, to: w[w.length - 1].to } : null
    }
    case 'day':       return { from: filter.date, to: filter.date }
    case 'range':     return { from: filter.from, to: filter.to }
    default:          return null
  }
}

/**
 * The filter as one or more windows that do not overlap, oldest first.
 * Every filter is one window except several months with gaps between them:
 * Jan + Mar is two windows, Jan + Feb + Mar is one.
 */
export function dateFilterWindows(filter: DateFilterValue): DateWindow[] | null {
  if (!filter) return null
  if (filter.type !== 'months') {
    const w = dateFilterWindow(filter)
    return w ? [w] : null
  }
  const keys = [...new Set(filter.months)].filter(k => /^\d{4}-\d{2}$/.test(k)).sort()
  if (keys.length === 0) return null
  const lastDay = (k: string) => {
    const [y, m] = k.split('-').map(Number)
    return `${k}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
  }
  const nextKey = (k: string) => {
    const [y, m] = k.split('-').map(Number)
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  }
  const out: DateWindow[] = []
  let start = keys[0]
  let end = keys[0]
  for (const k of keys.slice(1)) {
    if (k === nextKey(end)) { end = k; continue }
    out.push({ from: `${start}-01`, to: lastDay(end) })
    start = end = k
  }
  out.push({ from: `${start}-01`, to: lastDay(end) })
  return out
}
