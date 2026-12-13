import { describe, it, expect } from 'vitest'
import {
  benchmarkDue, formatPlanTime, normalizeIgUsername, normalizePlanTime, pickWeekAgo, planTally,
  sortPlan, summarizeMedia, targetProgress, type BenchmarkReading,
} from './growth'

describe('normalizeIgUsername', () => {
  it('accepts handles, @handles and profile links', () => {
    expect(normalizeIgUsername('giftale.store')).toBe('giftale.store')
    expect(normalizeIgUsername(' @Giftale.Store ')).toBe('giftale.store')
    expect(normalizeIgUsername('https://www.instagram.com/gulbonda/reels/')).toBe('gulbonda')
    expect(normalizeIgUsername('instagram.com/malappuram_craft_shop_?hl=en')).toBe('malappuram_craft_shop_')
  })
  it('refuses anything that cannot be a username', () => {
    expect(normalizeIgUsername('')).toBeNull()
    expect(normalizeIgUsername('two words')).toBeNull()
    expect(normalizeIgUsername('a'.repeat(31))).toBeNull()
    expect(normalizeIgUsername('x){followers_count}')).toBeNull()
  })
})

describe('plan times', () => {
  it('reads 24-hour and AM/PM times', () => {
    expect(normalizePlanTime('19:30')).toBe('19:30:00')
    expect(normalizePlanTime('7:30 pm')).toBe('19:30:00')
    expect(normalizePlanTime('12:15 AM')).toBe('00:15:00')
    expect(normalizePlanTime('12:00 PM')).toBe('12:00:00')
    expect(normalizePlanTime('13:30:00')).toBe('13:30:00')
  })
  it('gives null for empty or impossible times', () => {
    expect(normalizePlanTime('')).toBeNull()
    expect(normalizePlanTime('25:00')).toBeNull()
    expect(normalizePlanTime('13:00 PM')).toBeNull()
    expect(normalizePlanTime('evening')).toBeNull()
  })
  it('formats for people', () => {
    expect(formatPlanTime('19:30:00')).toBe('7:30 PM')
    expect(formatPlanTime('00:05:00')).toBe('12:05 AM')
    expect(formatPlanTime('12:00:00')).toBe('12:00 PM')
    expect(formatPlanTime(null)).toBe('')
  })
})

describe('summarizeMedia', () => {
  const now = new Date('2026-12-09T12:00:00Z')
  it('counts posts and reels of the last 28 days and averages the 12 newest', () => {
    const s = summarizeMedia([
      { timestamp: '2026-12-08T10:00:00+0000', media_product_type: 'REELS', like_count: 10, comments_count: 2 },
      { timestamp: '2026-12-01T10:00:00+0000', media_product_type: 'FEED', like_count: 4, comments_count: 0 },
      { timestamp: '2026-10-01T10:00:00+0000', media_product_type: 'REELS', like_count: 6, comments_count: 0 },
    ], now)
    expect(s.posts28).toBe(2)
    expect(s.reels28).toBe(1)
    expect(s.avgInteractions).toBe(7.3)
    expect(s.lastPostAt).toBe('2026-12-08T10:00:00.000Z')
  })
  it('counts comments when likes are hidden, and gives null when nothing shows', () => {
    expect(summarizeMedia([{ timestamp: '2026-12-08T10:00:00Z', comments_count: 3 }], now).avgInteractions).toBe(3)
    expect(summarizeMedia([{ timestamp: '2026-12-08T10:00:00Z' }], now).avgInteractions).toBeNull()
  })
  it('handles an account with no posts', () => {
    expect(summarizeMedia([], now)).toEqual({ posts28: 0, reels28: 0, avgInteractions: null, lastPostAt: null })
  })
})

describe('weekly readings', () => {
  const r = (taken_on: string): BenchmarkReading => ({
    taken_on, followers: 1, media_count: 1, posts_28d: 0, reels_28d: 0, avg_interactions: null, last_post_at: null,
  })
  it('compares with the newest reading at least 6 days older', () => {
    const rows = [r('2026-12-09'), r('2026-12-05'), r('2026-12-03'), r('2026-11-26')]
    expect(pickWeekAgo(rows, '2026-12-09')?.taken_on).toBe('2026-12-03')
    expect(pickWeekAgo([r('2026-12-09')], '2026-12-09')).toBeNull()
  })
  it('is due with no reading or one 6+ days old', () => {
    expect(benchmarkDue(null, '2026-12-09')).toBe(true)
    expect(benchmarkDue('2026-12-04', '2026-12-09')).toBe(false)
    expect(benchmarkDue('2026-12-03', '2026-12-09')).toBe(true)
  })
})

describe('targets and plan', () => {
  it('clamps progress and leaves no actual as null', () => {
    expect(targetProgress(4, 100)).toBe(4)
    expect(targetProgress(150, 100)).toBe(100)
    expect(targetProgress(null, 100)).toBeNull()
    expect(targetProgress(0, 0)).toBe(100)
  })
  it('sorts by date then time, untimed last', () => {
    const rows = sortPlan([
      { post_date: '2026-12-10', post_time: '22:00:00', title: 'b' },
      { post_date: '2026-12-10', post_time: null, title: 'a' },
      { post_date: '2026-12-10', post_time: '13:30:00', title: 'c' },
      { post_date: '2026-12-09', post_time: '19:30:00', title: 'd' },
    ])
    expect(rows.map(x => x.title)).toEqual(['d', 'c', 'b', 'a'])
  })
  it('tallies statuses', () => {
    const t = planTally([{ status: 'posted' }, { status: 'to_make' }, { status: 'to_make' }])
    expect(t).toMatchObject({ total: 3, posted: 1, to_make: 2, ready: 0 })
  })
})
