import { describe, it, expect } from 'vitest'
import { monthlyReportMonth, pickStalePosts, staleSummary, type PlannedRequestRow } from './social-team-rules'

const req = (over: Partial<PlannedRequestRow>): PlannedRequestRow => ({
  id: 'r', ref_no: 240, title: 'Christmas offer', status: 'submitted',
  social_meta: { scheduled_date: '2026-12-01' }, client: { name: 'Sea Star' }, ...over,
})

describe('old planned posts nobody started', () => {
  it('flags posts 3 or more days past their date, oldest first', () => {
    const r = pickStalePosts([
      req({ id: 'a', social_meta: { scheduled_date: '2026-12-21' } }),
      req({ id: 'b', social_meta: { scheduled_date: '2026-11-30' }, ref_no: 7 }),
      req({ id: 'c', social_meta: { scheduled_date: '2026-12-22' } }),
    ], '2026-12-24')
    expect(r.map(p => p.id)).toEqual(['b', 'a'])
    expect(r[0]).toMatchObject({ ref: 'REQ-0007', client: 'Sea Star', daysLate: 24 })
  })

  it('leaves started, finished and undated posts alone', () => {
    const r = pickStalePosts([
      req({ id: 'started', status: 'in_progress' }),
      req({ id: 'done', status: 'completed' }),
      req({ id: 'cancelled', status: 'cancelled' }),
      req({ id: 'nodate', social_meta: {} }),
      req({ id: 'nometa', social_meta: null }),
      req({ id: 'approved', status: 'approved' }),
    ], '2026-12-24')
    expect(r.map(p => p.id)).toEqual(['approved'])
  })

  it('summarises by client, biggest first', () => {
    const posts = pickStalePosts([
      req({ id: '1', client: { name: 'Kiswa' } }),
      req({ id: '2', social_meta: { scheduled_date: '2026-11-30' } }),
      req({ id: '3' }),
    ], '2026-12-24')
    expect(staleSummary(posts)).toBe('Sea Star 2 (oldest 2026-11-30) · Kiswa 1 (oldest 2026-12-01)')
  })
})

describe('monthly team report', () => {
  it('runs only on the 1st, for last month', () => {
    expect(monthlyReportMonth('2027-01-01')).toBe('2026-12')
    expect(monthlyReportMonth('2026-12-01')).toBe('2026-11')
    expect(monthlyReportMonth('2026-12-24')).toBeNull()
  })
})
