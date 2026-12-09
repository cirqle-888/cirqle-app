/* eslint-disable @typescript-eslint/no-explicit-any -- rows from the untyped Supabase admin client. */
/**
 * Brand growth — the one write path, shared by the page's server actions and
 * the MCP tools. Callers do the permission check; this validates every value
 * (the database checks again) and never touches anything but the four
 * brand-growth tables.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  GROWTH_METRICS, PLAN_STATUSES, PLAN_TYPES, normalizeIgUsername, normalizePlanTime,
  type GrowthMetric, type PlanStatus, type PlanType,
} from './growth'

export type WriteResult<T = void> = { ok: true; data: T } | { ok: false; error: string }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MIGRATION = 'Brand growth is not set up in the database yet (migration 20261209170000_brand_growth).'
const explain = (e: any) => (/brand_(content_plan|benchmarks|benchmark_snapshots|growth_targets)/.test(String(e?.message ?? '')) && /does not exist|schema cache/i.test(String(e?.message ?? '')))
  ? MIGRATION : String(e?.message ?? 'Could not save.')

const clean = (v: string | null | undefined, max: number) => {
  const s = (v ?? '').trim()
  return s ? s.slice(0, max) : null
}

export interface PlanInput {
  post_date: string
  post_time?: string | null
  content_type?: string
  title: string
  offer?: string | null
  status?: string
  notes?: string | null
}

function planRow(input: PlanInput): WriteResult<Record<string, unknown>> {
  if (!ISO_DATE.test(input.post_date ?? '')) return { ok: false, error: 'Give the date as YYYY-MM-DD.' }
  const title = clean(input.title, 200)
  if (!title) return { ok: false, error: 'Give the post a title.' }
  const type = (input.content_type ?? 'post') as PlanType
  if (!PLAN_TYPES.includes(type)) return { ok: false, error: `Format must be one of: ${PLAN_TYPES.join(', ')}.` }
  const status = (input.status ?? 'to_make') as PlanStatus
  if (!PLAN_STATUSES.includes(status)) return { ok: false, error: `Status must be one of: ${PLAN_STATUSES.join(', ')}.` }
  const rawTime = (input.post_time ?? '').trim()
  const time = normalizePlanTime(rawTime)
  if (rawTime && !time) return { ok: false, error: 'Give the time like 19:30 or 7:30 PM.' }
  return {
    ok: true,
    data: {
      post_date: input.post_date, post_time: time, content_type: type, title,
      offer: clean(input.offer, 200), status, notes: clean(input.notes, 2000),
    },
  }
}

export async function addPlanItems(admin: SupabaseClient, brandId: string, items: PlanInput[], createdBy: string | null): Promise<WriteResult<{ added: number; skipped: number }>> {
  if (!items.length) return { ok: false, error: 'Nothing to add.' }
  const rows: Record<string, unknown>[] = []
  for (const [i, item] of items.entries()) {
    const r = planRow(item)
    if (!r.ok) return { ok: false, error: items.length > 1 ? `Item ${i + 1}: ${r.error}` : r.error }
    rows.push({ ...r.data, brand_id: brandId, created_by: createdBy })
  }
  // Same day + title already planned = skipped, so sending twice is safe.
  const { data: existing, error: readErr } = await admin.from('brand_content_plan')
    .select('post_date, title').eq('brand_id', brandId).is('deleted_at', null)
    .in('post_date', [...new Set(rows.map(r => r.post_date as string))])
  if (readErr) return { ok: false, error: explain(readErr) }
  const have = new Set((existing ?? []).map((e: any) => `${e.post_date}|${e.title}`))
  const fresh = rows.filter(r => !have.has(`${r.post_date}|${r.title}`))
  if (fresh.length) {
    const { error } = await admin.from('brand_content_plan').insert(fresh)
    if (error) return { ok: false, error: explain(error) }
  }
  return { ok: true, data: { added: fresh.length, skipped: rows.length - fresh.length } }
}

export async function updatePlanItem(
  admin: SupabaseClient, id: string, patch: Partial<PlanInput>, brandId?: string,
): Promise<WriteResult<{ title: string; changed: string[] }>> {
  let q = admin.from('brand_content_plan').select('id, brand_id, post_date, post_time, content_type, title, offer, status, notes').eq('id', id).is('deleted_at', null)
  if (brandId) q = q.eq('brand_id', brandId)
  const { data: cur, error } = await q.maybeSingle()
  if (error) return { ok: false, error: explain(error) }
  if (!cur) return { ok: false, error: 'That plan item was not found.' }
  const merged: PlanInput = {
    post_date: patch.post_date ?? cur.post_date,
    post_time: patch.post_time !== undefined ? patch.post_time : cur.post_time,
    content_type: patch.content_type ?? cur.content_type,
    title: patch.title ?? cur.title,
    offer: patch.offer !== undefined ? patch.offer : cur.offer,
    status: patch.status ?? cur.status,
    notes: patch.notes !== undefined ? patch.notes : cur.notes,
  }
  const r = planRow(merged)
  if (!r.ok) return r
  const changed = Object.keys(r.data).filter(k => String((r.data as any)[k] ?? '') !== String((cur as any)[k] ?? ''))
  if (changed.length) {
    const { error: upErr } = await admin.from('brand_content_plan')
      .update({ ...r.data, updated_at: new Date().toISOString() }).eq('id', id)
    if (upErr) return { ok: false, error: explain(upErr) }
  }
  return { ok: true, data: { title: r.data.title as string, changed } }
}

export async function removePlanItem(admin: SupabaseClient, id: string, brandId?: string): Promise<WriteResult> {
  let q = admin.from('brand_content_plan').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null)
  if (brandId) q = q.eq('brand_id', brandId)
  const { error } = await q
  return error ? { ok: false, error: explain(error) } : { ok: true, data: undefined }
}

export async function addBenchmark(
  admin: SupabaseClient, brandId: string, rawUsername: string, base: string | null, createdBy: string | null,
): Promise<WriteResult<{ username: string; restored: boolean }>> {
  const username = normalizeIgUsername(rawUsername)
  if (!username) return { ok: false, error: 'Give an Instagram username like giftale.store or a profile link.' }
  const { data: existing, error } = await admin.from('brand_benchmarks')
    .select('id, archived_at').eq('brand_id', brandId).eq('ig_username', username).maybeSingle()
  if (error) return { ok: false, error: explain(error) }
  if (existing && !existing.archived_at) return { ok: false, error: `@${username} is already on the list.` }
  if (existing) {
    const { error: upErr } = await admin.from('brand_benchmarks')
      .update({ archived_at: null, base: clean(base, 60), last_error: null }).eq('id', existing.id)
    return upErr ? { ok: false, error: explain(upErr) } : { ok: true, data: { username, restored: true } }
  }
  const { data: last } = await admin.from('brand_benchmarks').select('display_order')
    .eq('brand_id', brandId).order('display_order', { ascending: false }).limit(1)
  const { error: insErr } = await admin.from('brand_benchmarks').insert({
    brand_id: brandId, ig_username: username, base: clean(base, 60),
    display_order: Number(last?.[0]?.display_order ?? 0) + 1, created_by: createdBy,
  })
  return insErr ? { ok: false, error: explain(insErr) } : { ok: true, data: { username, restored: false } }
}

/** Off the list; its readings stay, and adding the name again brings it back. */
export async function archiveBenchmark(admin: SupabaseClient, id: string, brandId?: string): Promise<WriteResult> {
  let q = admin.from('brand_benchmarks').update({ archived_at: new Date().toISOString() }).eq('id', id).eq('is_self', false)
  if (brandId) q = q.eq('brand_id', brandId)
  const { error } = await q
  return error ? { ok: false, error: explain(error) } : { ok: true, data: undefined }
}

export async function setGrowthTarget(
  admin: SupabaseClient, brandId: string, metric: string, target: number, dueOn: string | null,
): Promise<WriteResult> {
  if (!(GROWTH_METRICS as readonly string[]).includes(metric)) return { ok: false, error: `Metric must be one of: ${GROWTH_METRICS.join(', ')}.` }
  if (!Number.isFinite(target) || target < 0 || target > 1e12) return { ok: false, error: 'Give a target of 0 or more.' }
  if (dueOn && !ISO_DATE.test(dueOn)) return { ok: false, error: 'Give the date as YYYY-MM-DD.' }
  const { error } = await admin.from('brand_growth_targets').upsert({
    brand_id: brandId, metric: metric as GrowthMetric, target: Math.round(target * 10) / 10,
    due_on: dueOn || null, updated_at: new Date().toISOString(),
  }, { onConflict: 'brand_id,metric' })
  return error ? { ok: false, error: explain(error) } : { ok: true, data: undefined }
}
