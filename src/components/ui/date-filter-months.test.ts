import { describe, it, expect } from 'vitest'
import { matchesDateFilter, getDateFilterLabel, monthsLabel, type DateFilterValue } from './date-filter'
import { dateFilterWindow, dateFilterWindows } from '@/lib/analytics/window'
import { windowForFilter } from '@/lib/reports/date-bounds'
import { sliceView, type AnalyticsView } from '@/lib/analytics/view'

const janMar: DateFilterValue = { type: 'months', months: ['2027-01', '2027-03'] }

describe('several months in the date filter', () => {
  it('matches only the ticked months', () => {
    expect(matchesDateFilter('2027-01-01', janMar)).toBe(true)
    expect(matchesDateFilter('2027-01-31', janMar)).toBe(true)
    expect(matchesDateFilter('2027-02-15', janMar)).toBe(false)
    expect(matchesDateFilter('2027-03-31', janMar)).toBe(true)
    expect(matchesDateFilter('2026-12-31', janMar)).toBe(false)
    expect(matchesDateFilter('2027-03-10T23:30:00+05:30', janMar)).toBe(true)
  })

  it('labels them shortly', () => {
    expect(getDateFilterLabel(janMar)).toBe('Jan, Mar 2027')
    expect(monthsLabel(['2027-01', '2026-12'])).toBe('Dec 2026, Jan 2027')
    expect(monthsLabel(['2027-01', '2027-02', '2027-03', '2027-04'])).toBe('4 months')
  })

  it('splits months with gaps into separate windows, joins neighbours', () => {
    expect(dateFilterWindows(janMar)).toEqual([
      { from: '2027-01-01', to: '2027-01-31' },
      { from: '2027-03-01', to: '2027-03-31' },
    ])
    expect(dateFilterWindows({ type: 'months', months: ['2027-01', '2026-12', '2027-02'] })).toEqual([
      { from: '2026-12-01', to: '2027-02-28' },
    ])
    expect(dateFilterWindow(janMar)).toEqual({ from: '2027-01-01', to: '2027-03-31' })
  })

  it('server fetch window covers first to last month', () => {
    expect(windowForFilter(janMar)).toMatchObject({ from: '2027-01-01', to: '2027-03-31' })
  })

  it('dashboard totals leave out the month in between', () => {
    const view: AnalyticsView = {
      months: [], byClient: [], byService: [], taskValue: 0, taskCount: 0, revenue: 0, creativeCount: 0,
      days: [
        { date: '2027-01-10', value: 100, count: 1, quantity: 1 },
        { date: '2027-02-10', value: 200, count: 1, quantity: 1 },
        { date: '2027-03-10', value: 400, count: 1, quantity: 1 },
      ] as AnalyticsView['days'],
    }
    const s = sliceView(view, dateFilterWindows(janMar)!)
    expect(s.taskValue).toBe(500)
    expect(s.taskCount).toBe(2)
  })
})
