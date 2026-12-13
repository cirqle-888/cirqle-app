/* eslint-disable @typescript-eslint/no-explicit-any -- rows from the untyped Supabase admin client; each is narrowed into the types in ./growth before it leaves this file. */
/**
 * Brand growth — reads and the benchmark refresh. Server-only (admin client).
 *
 * Every read is best-effort like the rest of the Brands pages: before the
 * 20261209170000_brand_growth migration runs, `migrated` is false and the page
 * shows a notice instead of failing.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { addDaysISO, todayISO } from '@/lib/utils/local-date'
import { resolveAccountToken } from '@/lib/integrations/meta/insights'
import { discoverInstagramAccount } from '@/lib/integrations/meta/business-discovery'
import { MetaApiError, redactTokens } from '@/lib/integrations/meta/client'
import type { Brand } from './brands'
import {
  GROWTH_METRICS, benchmarkDue, pickWeekAgo, sortPlan,
  type BenchmarkReading, type BenchmarkRow, type GrowthActuals, type GrowthMetric,
  type GrowthTarget, type PlanItem, type PlanStatus, type PlanType,
} from './growth'

export interface BrandGrowth {
  migrated: boolean
  plan: PlanItem[]
  benchmarks: BenchmarkRow[]
  targets: GrowthTarget[]
  actuals: GrowthActuals
  /** The brand's own Instagram accounts (the source of the actuals). */
  instagram: { id: string; username: string | null }[]
}

const READING_COLS = 'benchmark_id, taken_on, followers, media_count, posts_28d, reels_28d, avg_interactions, last_post_at'

const isMissingTable = (e: any) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(String(e.message ?? '')))

function toReading(r: any): BenchmarkReading {
  const n = (v: any) => (v == null ? null : Number(v))
  return {
    taken_on: String(r.taken_on),
    followers: n(r.followers),
    media_count: n(r.media_count),
    posts_28d: n(r.posts_28d),
    reels_28d: n(r.reels_28d),
    avg_interactions: n(r.avg_interactions),
    last_post_at: r.last_post_at ?? null,
  }
}

/** The brand's own Instagram accounts (Cirqle-owned; the default brand also takes unbranded ones). */
async function brandInstagram(admin: SupabaseClient, brand: Brand): Promise<any[]> {
  let q = admin.from('social_accounts')
    .select('id, platform, username, external_id, followers_count, status, access_token, linked_page_account_id, connection_id, brand_id')
    .eq('owner_type', 'cirqle').eq('platform', 'instagram')
  q = brand.is_default ? q.or(`brand_id.eq.${brand.id},brand_id.is.null`) : q.eq('brand_id', brand.id)
  const { data, error } = await q
  return error ? [] : (data ?? [])
}

/** The brand's own numbers for the Weekly check, from what the daily Meta sync stored. */
async function loadActuals(admin: SupabaseClient, accounts: any[], today: string): Promise<GrowthActuals> {
  const out: GrowthActuals = { followers: null, reel_views: null, interactions_28d: null, posts_28d: null }
  if (!accounts.length) return out
  const ids = accounts.map(a => a.id)
  const from = addDaysISO(today, -27)

  const followers = accounts.map(a => a.followers_count).filter((v: any) => v != null)
  if (followers.length) out.followers = followers.reduce((s: number, v: any) => s + Number(v), 0)

  try {
    const { data } = await admin.from('social_media_items')
      .select('media_product_type, is_story, views, posted_at')
      .in('account_id', ids).gte('posted_at', `${from}T00:00:00`)
    const rows = data ?? []
    out.posts_28d = rows.length
    const reels = rows.filter((r: any) => String(r.media_product_type ?? '').toUpperCase() === 'REELS' && r.views != null)
    out.reel_views = reels.length ? Math.round(reels.reduce((s: number, r: any) => s + Number(r.views), 0) / reels.length) : null
  } catch { /* keep nulls */ }

  try {
    const { data } = await admin.from('social_account_insights_daily')
      .select('total_interactions').in('account_id', ids).gte('metric_date', from).lte('metric_date', today)
    const rows = (data ?? []).filter((r: any) => r.total_interactions != null)
    if (rows.length) out.interactions_28d = rows.reduce((s: number, r: any) => s + Number(r.total_interactions), 0)
  } catch { /* keep nulls */ }

  return out
}

export async function loadBrandGrowth(admin: SupabaseClient, brand: Brand, today: string = todayISO()): Promise<BrandGrowth> {
  const accounts = await brandInstagram(admin, brand)
  const instagram = accounts.map(a => ({ id: a.id as string, username: (a.username as string | null) ?? null }))
  const actuals = await loadActuals(admin, accounts, today)
  const empty: BrandGrowth = { migrated: false, plan: [], benchmarks: [], targets: [], actuals, instagram }

  const planRes = await admin.from('brand_content_plan')
    .select('id, post_date, post_time, content_type, title, offer, status, notes')
    .eq('brand_id', brand.id).is('deleted_at', null)
    .order('post_date').order('post_time', { nullsFirst: false }).limit(1000)
  if (planRes.error) {
    if (isMissingTable(planRes.error)) return empty
    throw planRes.error
  }
  const plan: PlanItem[] = sortPlan((planRes.data ?? []).map((r: any) => ({
    id: r.id,
    post_date: String(r.post_date),
    post_time: r.post_time ?? null,
    content_type: r.content_type as PlanType,
    title: r.title,
    offer: r.offer ?? null,
    status: r.status as PlanStatus,
    notes: r.notes ?? null,
  })))

  const { data: marks } = await admin.from('brand_benchmarks')
    .select('id, ig_username, base, is_self, display_order, last_error')
    .eq('brand_id', brand.id).is('archived_at', null).order('display_order').order('created_at')
  const markRows = marks ?? []
  const readings = markRows.length
    ? ((await admin.from('brand_benchmark_snapshots').select(READING_COLS)
        .in('benchmark_id', markRows.map((m: any) => m.id))
        .gte('taken_on', addDaysISO(today, -60)).order('taken_on', { ascending: false })).data ?? [])
    : []
  const byMark = new Map<string, BenchmarkReading[]>()
  for (const r of readings as any[]) {
    const list = byMark.get(r.benchmark_id) ?? []
    list.push(toReading(r))
    byMark.set(r.benchmark_id, list)
  }
  const benchmarks: BenchmarkRow[] = markRows.map((m: any) => {
    const list = byMark.get(m.id) ?? []
    const latest = list[0] ?? null
    return {
      id: m.id,
      ig_username: m.ig_username,
      base: m.base ?? null,
      is_self: !!m.is_self,
      last_error: m.last_error ?? null,
      latest,
      weekAgo: latest ? pickWeekAgo(list.slice(1), latest.taken_on) : null,
    }
  })

  const { data: targetRows } = await admin.from('brand_growth_targets')
    .select('metric, target, due_on').eq('brand_id', brand.id)
  const targets: GrowthTarget[] = (targetRows ?? [])
    .filter((t: any) => (GROWTH_METRICS as readonly string[]).includes(t.metric))
    .map((t: any) => ({ metric: t.metric as GrowthMetric, target: Number(t.target), due_on: t.due_on ?? null }))
    .sort((a, b) => GROWTH_METRICS.indexOf(a.metric) - GROWTH_METRICS.indexOf(b.metric))

  return { migrated: true, plan, benchmarks, targets, actuals, instagram }
}

export interface RefreshResult {
  read: number
  failed: number
  skipped: number
  errors: string[]
}

/** A connected Cirqle Instagram account to read through: the brand's own first, else any. */
async function discoveryVia(admin: SupabaseClient, brandId: string): Promise<{ igUserId: string; token: string } | null> {
  const { data } = await admin.from('social_accounts')
    .select('id, platform, external_id, access_token, linked_page_account_id, connection_id, status, brand_id')
    .eq('owner_type', 'cirqle').eq('platform', 'instagram').neq('status', 'disconnected')
  const rows = (data ?? []).sort((a: any, b: any) => Number(b.brand_id === brandId) - Number(a.brand_id === brandId))
  for (const a of rows) {
    const token = await resolveAccountToken(admin, a).catch(() => null)
    if (token && a.external_id) return { igUserId: String(a.external_id), token }
  }
  return null
}

/**
 * Take today's reading for a brand's watched shops. Without `force`, only
 * shops whose last reading is 6+ days old are read, so the daily sync keeps a
 * weekly rhythm; "Refresh now" forces every shop.
 */
export async function refreshBrandBenchmarks(
  admin: SupabaseClient,
  brandId: string,
  opts: { force?: boolean; today?: string; deadline?: number } = {},
): Promise<RefreshResult> {
  const today = opts.today ?? todayISO()
  const out: RefreshResult = { read: 0, failed: 0, skipped: 0, errors: [] }
  const { data: marks, error } = await admin.from('brand_benchmarks')
    .select('id, ig_username').eq('brand_id', brandId).is('archived_at', null).order('display_order')
  if (error) { out.errors.push(error.message); return out }
  if (!marks?.length) return out

  const { data: last } = await admin.from('brand_benchmark_snapshots')
    .select('benchmark_id, taken_on').in('benchmark_id', marks.map((m: any) => m.id))
    .order('taken_on', { ascending: false }).limit(500)
  const lastOn = new Map<string, string>()
  for (const r of last ?? []) if (!lastOn.has(r.benchmark_id)) lastOn.set(r.benchmark_id, String(r.taken_on))

  const due = marks.filter((m: any) => opts.force || benchmarkDue(lastOn.get(m.id), today))
  out.skipped = marks.length - due.length
  if (!due.length) return out

  const via = await discoveryVia(admin, brandId)
  if (!via) {
    out.errors.push('No connected Instagram account to read through. Reconnect Instagram in Connections.')
    out.failed = due.length
    return out
  }

  for (const m of due) {
    if (opts.deadline && Date.now() > opts.deadline) { out.skipped += 1; continue }
    try {
      const r = await discoverInstagramAccount(via.igUserId, via.token, m.ig_username)
      const { error: upErr } = await admin.from('brand_benchmark_snapshots').upsert({
        benchmark_id: m.id,
        taken_on: today,
        followers: r.followers,
        media_count: r.mediaCount,
        posts_28d: r.posts28,
        reels_28d: r.reels28,
        avg_interactions: r.avgInteractions,
        last_post_at: r.lastPostAt,
      }, { onConflict: 'benchmark_id,taken_on' })
      if (upErr) throw upErr
      await admin.from('brand_benchmarks').update({ last_error: null }).eq('id', m.id)
      out.read += 1
    } catch (e: any) {
      const msg = redactTokens(e instanceof MetaApiError
        ? (e.code === 110 || /business_discovery|cannot be found|not.*business/i.test(e.message)
            ? 'Instagram does not share this account (it may be a personal account or the name changed).'
            : e.message)
        : String(e?.message ?? e)).slice(0, 480)
      await admin.from('brand_benchmarks').update({ last_error: msg }).eq('id', m.id)
      out.failed += 1
      out.errors.push(`@${m.ig_username}: ${msg}`)
    }
  }
  return out
}

/** Every brand's due readings, for the daily social sync. Never throws. */
export async function refreshDueBenchmarks(admin: SupabaseClient, deadline: number): Promise<RefreshResult> {
  const total: RefreshResult = { read: 0, failed: 0, skipped: 0, errors: [] }
  try {
    const { data, error } = await admin.from('brand_benchmarks').select('brand_id').is('archived_at', null)
    if (error) return total
    for (const brandId of [...new Set((data ?? []).map((r: any) => r.brand_id as string))]) {
      if (Date.now() > deadline) break
      const r = await refreshBrandBenchmarks(admin, brandId, { deadline })
      total.read += r.read; total.failed += r.failed; total.skipped += r.skipped
      total.errors.push(...r.errors)
    }
  } catch (e: any) {
    total.errors.push(String(e?.message ?? e))
  }
  return total
}
