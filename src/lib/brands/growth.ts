/**
 * Brand growth — the content plan, Instagram benchmarks and weekly targets of
 * one of Cirqle's own brands. Pure helpers and types only: no database, no
 * network, so the rules are testable on their own (growth.test.ts).
 */

export const PLAN_STATUSES = ['to_make', 'ready', 'scheduled', 'posted', 'skipped'] as const
export type PlanStatus = (typeof PLAN_STATUSES)[number]

export const PLAN_STATUS_LABEL: Record<PlanStatus, string> = {
  to_make: 'To make',
  ready: 'Ready',
  scheduled: 'Scheduled',
  posted: 'Posted',
  skipped: 'Skipped',
}

export const PLAN_TYPES = ['post', 'reel', 'story', 'carousel', 'video', 'other'] as const
export type PlanType = (typeof PLAN_TYPES)[number]

export const PLAN_TYPE_LABEL: Record<PlanType, string> = {
  post: 'Single post',
  reel: 'Reel',
  story: 'Story',
  carousel: 'Carousel',
  video: 'Video',
  other: 'Other',
}

export const GROWTH_METRICS = ['followers', 'reel_views', 'interactions_28d', 'posts_28d'] as const
export type GrowthMetric = (typeof GROWTH_METRICS)[number]

export const GROWTH_METRIC_LABEL: Record<GrowthMetric, string> = {
  followers: 'Instagram followers',
  reel_views: 'Views per reel (last 28 days)',
  interactions_28d: 'Interactions, last 28 days',
  posts_28d: 'Posts + stories, last 28 days',
}

export interface PlanItem {
  id: string
  post_date: string
  post_time: string | null
  content_type: PlanType
  title: string
  offer: string | null
  status: PlanStatus
  notes: string | null
}

export interface BenchmarkRow {
  id: string
  ig_username: string
  base: string | null
  is_self: boolean
  last_error: string | null
  latest: BenchmarkReading | null
  /** The reading closest to 7 days before the latest one, for "this week". */
  weekAgo: BenchmarkReading | null
}

export interface BenchmarkReading {
  taken_on: string
  followers: number | null
  media_count: number | null
  posts_28d: number | null
  reels_28d: number | null
  avg_interactions: number | null
  last_post_at: string | null
}

export interface GrowthTarget {
  metric: GrowthMetric
  target: number
  due_on: string | null
}

/** The brand's own numbers for the Weekly check; null = no data yet. */
export type GrowthActuals = Record<GrowthMetric, number | null>

/** "@Giftale.Store " / "instagram.com/giftale.store/" → "giftale.store"; null if not a username. */
export function normalizeIgUsername(raw: string | null | undefined): string | null {
  let s = (raw ?? '').trim().toLowerCase()
  s = s.replace(/^(https?:\/\/)?(www\.)?instagram\.com\//, '').replace(/^@/, '')
  s = s.split(/[/?#]/)[0] ?? ''
  return /^[a-z0-9._]{1,30}$/.test(s) ? s : null
}

/** "19:30" / "19:30:00" / "7:30 PM" → "19:30:00"; null when empty or not a time. */
export function normalizePlanTime(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().toUpperCase()
  if (!s) return null
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2])
  if (m[3]) {
    if (h < 1 || h > 12) return null
    if (m[3] === 'PM' && h !== 12) h += 12
    if (m[3] === 'AM' && h === 12) h = 0
  }
  if (h > 23 || min > 59) return null
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`
}

/** "19:30:00" → "7:30 PM". */
export function formatPlanTime(t: string | null | undefined): string {
  if (!t) return ''
  const [hs, ms] = t.split(':')
  const h = Number(hs)
  if (!Number.isFinite(h)) return ''
  const suffix = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${ms ?? '00'} ${suffix}`
}

/** One media item as Instagram Business Discovery returns it. */
export interface DiscoveryMedia {
  timestamp?: string
  media_type?: string
  media_product_type?: string
  like_count?: number
  comments_count?: number
}

export interface MediaSummary {
  posts28: number
  reels28: number
  avgInteractions: number | null
  lastPostAt: string | null
}

const DAY_MS = 86_400_000

/**
 * Feed posts and reels in the last 28 days, and the average likes + comments
 * of the 12 newest posts. Stories never reach Business Discovery, so they are
 * not counted here. A post whose likes are hidden counts its comments only; if
 * no post shows either number the average is null, not 0.
 */
export function summarizeMedia(media: readonly DiscoveryMedia[], now: Date): MediaSummary {
  const since = now.getTime() - 28 * DAY_MS
  const dated = media
    .map(m => ({ m, t: m.timestamp ? Date.parse(m.timestamp) : NaN }))
    .filter(x => Number.isFinite(x.t))
    .sort((a, b) => b.t - a.t)
  const recent = dated.filter(x => x.t >= since && x.t <= now.getTime() + DAY_MS)
  const newest = dated.slice(0, 12).filter(x => x.m.like_count != null || x.m.comments_count != null)
  const avg = newest.length
    ? Math.round((newest.reduce((s, x) => s + (x.m.like_count ?? 0) + (x.m.comments_count ?? 0), 0) / newest.length) * 10) / 10
    : null
  return {
    posts28: recent.length,
    reels28: recent.filter(x => (x.m.media_product_type ?? '').toUpperCase() === 'REELS').length,
    avgInteractions: avg,
    lastPostAt: dated[0] ? new Date(dated[0].t).toISOString() : null,
  }
}

/** The reading to compare the latest with: the newest one at least 6 days older. */
export function pickWeekAgo(readings: readonly BenchmarkReading[], latestOn: string): BenchmarkReading | null {
  const cutoff = Date.parse(`${latestOn}T00:00:00Z`) - 6 * DAY_MS
  let best: BenchmarkReading | null = null
  for (const r of readings) {
    const t = Date.parse(`${r.taken_on}T00:00:00Z`)
    if (t <= cutoff && (!best || t > Date.parse(`${best.taken_on}T00:00:00Z`))) best = r
  }
  return best
}

/** Whether a watched shop is due a new reading (none yet, or the last is 6+ days old). */
export function benchmarkDue(lastTakenOn: string | null | undefined, today: string): boolean {
  if (!lastTakenOn) return true
  return Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastTakenOn}T00:00:00Z`) >= 6 * DAY_MS
}

/** Progress towards a target, 0–100, or null when there is no actual yet. */
export function targetProgress(actual: number | null, target: number): number | null {
  if (actual == null) return null
  if (target <= 0) return 100
  return Math.max(0, Math.min(100, Math.round((actual / target) * 100)))
}

/** Plan rows in posting order: date, then time (untimed last), then title. */
export function sortPlan<T extends Pick<PlanItem, 'post_date' | 'post_time' | 'title'>>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) =>
    a.post_date.localeCompare(b.post_date)
    || (a.post_time ?? '99').localeCompare(b.post_time ?? '99')
    || a.title.localeCompare(b.title))
}

/** Counts by status, for the plan's header. */
export function planTally(rows: readonly Pick<PlanItem, 'status'>[]): Record<PlanStatus, number> & { total: number } {
  const out = { to_make: 0, ready: 0, scheduled: 0, posted: 0, skipped: 0, total: rows.length }
  for (const r of rows) out[r.status] += 1
  return out
}
