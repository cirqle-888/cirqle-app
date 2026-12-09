'use client'

/**
 * A Cirqle brand's growth page: Weekly check (targets against the brand's own
 * Instagram numbers), Benchmarks (the shops it watches) and the Content plan.
 * Most-used first: the plan's next posts and their status are one tap away;
 * adding shops and changing targets sit behind small buttons.
 */

import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  CalendarDays, Check, ExternalLink, Loader2, Pencil, Plus, RefreshCw, Target, Trash2, TrendingDown, TrendingUp, X,
} from 'lucide-react'
import Header from '@/components/layout/header'
import Select from '@/components/ui/select'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ToastContainer, useToast } from '@/components/ui/toast'
import InfoTip from '@/components/ui/info-tip'
import type { BrandGrowth } from '@/lib/brands/growth-load'
import {
  GROWTH_METRICS, GROWTH_METRIC_LABEL, PLAN_STATUSES, PLAN_STATUS_LABEL, PLAN_TYPES, PLAN_TYPE_LABEL,
  formatPlanTime, planTally, targetProgress,
  type BenchmarkRow, type GrowthMetric, type PlanItem, type PlanStatus,
} from '@/lib/brands/growth'
import { BrandMark, compact } from '../../brand-ui'
import {
  addGrowthBenchmark, addGrowthPlanItem, refreshGrowthBenchmarks, removeGrowthBenchmark,
  removeGrowthPlanItem, saveGrowthTarget, updateGrowthPlanItem,
} from '../../growth-actions'

interface Props {
  brand: { id: string; name: string; slug: string; color: string | null; logo_url: string | null }
  growth: BrandGrowth
  today: string
  canManage: boolean
}

const card = 'rounded-xl border border-border bg-card'
const field = 'h-9 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/20'

const STATUS_TONE: Record<PlanStatus, string> = {
  to_make: 'text-muted-foreground',
  ready: 'text-sky-600 dark:text-sky-400',
  scheduled: 'text-violet-600 dark:text-violet-400',
  posted: 'text-emerald-600 dark:text-emerald-400',
  skipped: 'text-muted-foreground line-through',
}

const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

export default function GrowthClient({ brand, growth, today, canManage }: Props) {
  const router = useRouter()
  const toast = useToast()
  const [pending, startTransition] = useTransition()

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) =>
    startTransition(async () => {
      const r = await fn()
      if (!r.ok) { toast.error(r.error || 'Could not save.'); return }
      if (done) toast.success(done)
      router.refresh()
    })

  return (
    <>
      <Header
        title={`${brand.name} growth`}
        crumbLabel="Growth"
        subtitle="Plan, benchmarks and weekly targets"
        actions={
          <Link href={`/dashboard/cirqle-accounts/${brand.slug}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-secondary">
            <BrandMark brand={{ name: brand.name, color: brand.color, logo_url: brand.logo_url }} size={16} /> Brand page
          </Link>
        }
      />

      <div className="p-4 md:p-6 space-y-5 max-w-6xl">
        {!growth.migrated ? (
          <div className={`${card} p-4 text-sm`}>
            <p className="font-medium">Not set up in the database yet</p>
            <p className="text-muted-foreground text-xs mt-1">
              Run <code>supabase/migrations/20261209170000_brand_growth.sql</code> in the Supabase SQL editor, then reload.
            </p>
          </div>
        ) : (
          <>
            <WeeklyCheck growth={growth} brandId={brand.id} canManage={canManage} run={run} busy={pending} />
            <Benchmarks rows={growth.benchmarks} brandId={brand.id} canManage={canManage} run={run} busy={pending} />
            <ContentPlan plan={growth.plan} brandId={brand.id} today={today} canManage={canManage} run={run} busy={pending} />
          </>
        )}
      </div>
      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </>
  )
}

type Run = (fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) => void

// ── Weekly check ─────────────────────────────────────────────────────────────

function WeeklyCheck({ growth, brandId, canManage, run, busy }: { growth: BrandGrowth; brandId: string; canManage: boolean; run: Run; busy: boolean }) {
  const [editing, setEditing] = useState<GrowthMetric | null>(null)
  const byMetric = new Map(growth.targets.map(t => [t.metric, t]))
  const self = growth.instagram.map(a => a.username && `@${a.username}`).filter(Boolean).join(', ')

  return (
    <section aria-labelledby="wk-heading" className="space-y-2">
      <h2 id="wk-heading" className="flex items-center gap-1.5 text-sm font-semibold">
        <Target className="h-4 w-4 text-primary" /> Weekly check
        <InfoTip text={`From the daily Instagram sync${self ? ` of ${self}` : ''}. Check every Monday.`} />
      </h2>
      {growth.instagram.length === 0 && (
        <p className="text-xs text-muted-foreground">No Instagram account is linked to this brand yet, so there are no numbers to check.</p>
      )}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {GROWTH_METRICS.map(m => {
          const t = byMetric.get(m)
          const actual = growth.actuals[m]
          const pct = t ? targetProgress(actual, t.target) : null
          return (
            <div key={m} className={`${card} p-3 space-y-2`}>
              <div className="flex items-start justify-between gap-2">
                <p className="text-[11px] text-muted-foreground leading-tight">{GROWTH_METRIC_LABEL[m]}</p>
                {canManage && editing !== m && (
                  <button onClick={() => setEditing(m)} aria-label={`Change the ${GROWTH_METRIC_LABEL[m]} target`}
                    className="text-muted-foreground hover:text-foreground"><Pencil className="h-3 w-3" /></button>
                )}
              </div>
              <p className="text-lg font-semibold tabular-nums">
                {actual == null ? <span className="text-sm font-normal text-muted-foreground">{m === 'reel_views' ? 'No reels yet' : 'No data yet'}</span> : compact(actual)}
                {t && <span className="text-xs font-normal text-muted-foreground"> / {compact(t.target)}</span>}
              </p>
              {editing === m ? (
                <TargetForm metric={m} initial={t?.target ?? null} initialDue={t?.due_on ?? null} busy={busy}
                  onCancel={() => setEditing(null)}
                  onSave={(target, due) => { setEditing(null); run(() => saveGrowthTarget(brandId, m, target, due), 'Target saved') }} />
              ) : t ? (
                <>
                  <div className="h-1.5 rounded-full bg-secondary overflow-hidden" role="progressbar" aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100}>
                    <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-pink-500" style={{ width: `${pct ?? 0}%` }} />
                  </div>
                  <p className="text-[10px] text-muted-foreground">{pct ?? 0}%{t.due_on ? ` · by ${dayLabel(t.due_on)}` : ''}</p>
                </>
              ) : (
                <p className="text-[10px] text-muted-foreground">No target</p>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function TargetForm({ metric, initial, initialDue, busy, onSave, onCancel }: {
  metric: GrowthMetric; initial: number | null; initialDue: string | null; busy: boolean
  onSave: (target: number, due: string | null) => void; onCancel: () => void
}) {
  const [target, setTarget] = useState(initial == null ? '' : String(initial))
  const [due, setDue] = useState(initialDue ?? '')
  return (
    <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); const n = Number(target); if (target.trim() && Number.isFinite(n)) onSave(n, due || null) }}>
      <input type="number" min={0} step="any" value={target} onChange={e => setTarget(e.target.value)}
        aria-label={`Target for ${GROWTH_METRIC_LABEL[metric]}`} className={`${field} w-full h-8`} autoFocus />
      <input type="date" value={due} onChange={e => setDue(e.target.value)} aria-label="Reach it by" className={`${field} w-full h-8`} />
      <div className="flex gap-1.5">
        <button type="submit" disabled={busy} className="inline-flex items-center gap-1 rounded-md gradient-bg px-2 py-1 text-[11px] font-medium text-white disabled:opacity-60"><Check className="h-3 w-3" /> Save</button>
        <button type="button" onClick={onCancel} className="rounded-md border border-border px-2 py-1 text-[11px]">Cancel</button>
      </div>
    </form>
  )
}

// ── Benchmarks ───────────────────────────────────────────────────────────────

function Delta({ now, before }: { now: number | null | undefined; before: number | null | undefined }) {
  if (now == null || before == null || now === before) return null
  const up = now > before
  const Icon = up ? TrendingUp : TrendingDown
  return (
    <span className={`ml-1 inline-flex items-center gap-0.5 text-[10px] ${up ? 'text-emerald-600' : 'text-red-500'}`}>
      <Icon className="h-3 w-3" />{up ? '+' : '−'}{compact(Math.abs(now - before))}
    </span>
  )
}

function Benchmarks({ rows, brandId, canManage, run, busy }: { rows: BenchmarkRow[]; brandId: string; canManage: boolean; run: Run; busy: boolean }) {
  const [adding, setAdding] = useState(false)
  const [username, setUsername] = useState('')
  const [base, setBase] = useState('')
  const [removing, setRemoving] = useState<BenchmarkRow | null>(null)
  const sorted = useMemo(() => [...rows].sort((a, b) => Number(b.is_self) - Number(a.is_self)), [rows])
  const lastOn = rows.map(r => r.latest?.taken_on).filter(Boolean).sort().at(-1)

  return (
    <section aria-labelledby="bm-heading" className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-border/60">
        <h2 id="bm-heading" className="text-xs font-semibold">Benchmarks ({rows.length})</h2>
        <InfoTip text="Read from Instagram once a week by the daily sync. Posts count feed posts and reels; stories and reel views are not shared by Instagram." />
        <span className="text-[11px] text-muted-foreground">{lastOn ? `Last read ${dayLabel(lastOn)}` : 'Not read yet'}</span>
        {canManage && (
          <div className="ml-auto flex gap-1.5">
            <button disabled={busy} onClick={() => run(() => refreshGrowthBenchmarks(brandId), 'Benchmarks read')}
              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] font-medium hover:bg-secondary disabled:opacity-60">
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Refresh now
            </button>
            <button onClick={() => setAdding(v => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] font-medium hover:bg-secondary">
              <Plus className="h-3 w-3" /> Add shop
            </button>
          </div>
        )}
      </div>

      {adding && (
        <form className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-border/60 bg-secondary/30"
          onSubmit={e => {
            e.preventDefault()
            if (!username.trim()) return
            const u = username, b = base
            setUsername(''); setBase(''); setAdding(false)
            run(() => addGrowthBenchmark(brandId, u, b || null), 'Shop added')
          }}>
          <input value={username} onChange={e => setUsername(e.target.value)} placeholder="Instagram username or link"
            aria-label="Instagram username" className={`${field} h-8 flex-1 min-w-[180px]`} autoFocus />
          <input value={base} onChange={e => setBase(e.target.value)} placeholder="Place (optional)"
            aria-label="Where the shop is" className={`${field} h-8 w-40`} />
          <button type="submit" disabled={busy} className="rounded-lg gradient-bg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60">Add</button>
        </form>
      )}

      {rows.length === 0 ? (
        <p className="px-4 py-4 text-xs text-muted-foreground">No shops yet.{canManage ? ' Add the brand’s own account and the shops to compare with.' : ''}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[10px] text-muted-foreground text-left">
                <th className="px-4 py-2 font-medium">Account</th>
                <th className="px-2 py-2 font-medium text-right">Followers</th>
                <th className="px-2 py-2 font-medium text-right">Posts, 28 days</th>
                <th className="px-2 py-2 font-medium text-right">Reels, 28 days</th>
                <th className="px-2 py-2 font-medium text-right">Likes + comments</th>
                <th className="px-2 py-2 font-medium">Last post</th>
                {canManage && <th className="w-8" />}
              </tr>
            </thead>
            <tbody>
              {sorted.map(r => (
                <tr key={r.id} className={`border-t border-border/60 ${r.is_self ? 'bg-primary/[0.04]' : ''}`}>
                  <td className="px-4 py-2">
                    <a href={`https://www.instagram.com/${r.ig_username}/`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium hover:underline">
                      @{r.ig_username}<ExternalLink className="h-3 w-3 text-muted-foreground" />
                    </a>
                    {r.is_self && <span className="ml-1.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">You</span>}
                    <span className="block text-[11px] text-muted-foreground">
                      {r.base ?? ''}{r.last_error ? <span className="text-amber-600"> {r.base ? '· ' : ''}{r.last_error}</span> : null}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                    {r.latest?.followers != null ? compact(r.latest.followers) : '—'}
                    <Delta now={r.latest?.followers} before={r.weekAgo?.followers} />
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{r.latest?.posts_28d ?? '—'}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{r.latest?.reels_28d ?? '—'}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{r.latest?.avg_interactions != null ? compact(r.latest.avg_interactions) : '—'}</td>
                  <td className="px-2 py-2 text-xs text-muted-foreground whitespace-nowrap">
                    {r.latest?.last_post_at ? dayLabel(r.latest.last_post_at.slice(0, 10)) : '—'}
                  </td>
                  {canManage && (
                    <td className="pr-3 py-2 text-right">
                      {!r.is_self && (
                        <button onClick={() => setRemoving(r)} aria-label={`Stop watching @${r.ig_username}`}
                          className="text-muted-foreground hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {removing && (
        <ConfirmDialog
          title={`Stop watching @${removing.ig_username}?`}
          body="Its past readings are kept. Add it again any time to bring it back."
          confirmLabel="Stop watching"
          onCancel={() => setRemoving(null)}
          onConfirm={() => { const id = removing.id; setRemoving(null); run(() => removeGrowthBenchmark(brandId, id), 'Removed') }}
        />
      )}
    </section>
  )
}

// ── Content plan ─────────────────────────────────────────────────────────────

interface Draft { post_date: string; post_time: string; content_type: string; title: string; offer: string }

const draftOf = (p?: PlanItem, today?: string): Draft => ({
  post_date: p?.post_date ?? today ?? '',
  post_time: p?.post_time?.slice(0, 5) ?? '',
  content_type: p?.content_type ?? 'post',
  title: p?.title ?? '',
  offer: p?.offer ?? '',
})

function PlanForm({ initial, busy, onSave, onCancel, label }: { initial: Draft; busy: boolean; label: string; onSave: (d: Draft) => void; onCancel: () => void }) {
  const [d, setD] = useState(initial)
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setD(v => ({ ...v, [k]: e.target.value }))
  return (
    <form className="grid gap-2 sm:grid-cols-[130px_100px_130px_1fr_180px_auto] items-center"
      onSubmit={e => { e.preventDefault(); if (d.title.trim() && d.post_date) onSave(d) }}>
      <input type="date" value={d.post_date} onChange={set('post_date')} aria-label="Date" className={`${field} h-8`} required />
      <input type="time" value={d.post_time} onChange={set('post_time')} aria-label="Time" className={`${field} h-8`} />
      <Select value={d.content_type} onChange={set('content_type')} aria-label="Format" className={`${field} h-8`}>
        {PLAN_TYPES.map(t => <option key={t} value={t}>{PLAN_TYPE_LABEL[t]}</option>)}
      </Select>
      <input value={d.title} onChange={set('title')} placeholder="What the post is" aria-label="Title" className={`${field} h-8`} required autoFocus />
      <input value={d.offer} onChange={set('offer')} placeholder="Gift and price" aria-label="Gift and price" className={`${field} h-8`} />
      <div className="flex gap-1.5">
        <button type="submit" disabled={busy} className="rounded-lg gradient-bg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60">{label}</button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-border px-2.5 py-1.5 text-xs">Cancel</button>
      </div>
    </form>
  )
}

function ContentPlan({ plan, brandId, today, canManage, run, busy }: { plan: PlanItem[]; brandId: string; today: string; canManage: boolean; run: Run; busy: boolean }) {
  const [showPast, setShowPast] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [removing, setRemoving] = useState<PlanItem | null>(null)

  const weekAgo = useMemo(() => {
    const d = new Date(`${today}T00:00:00`); d.setDate(d.getDate() - 7); return d.toLocaleDateString('en-CA')
  }, [today])
  const visible = showPast ? plan : plan.filter(p => p.post_date >= weekAgo || (p.status !== 'posted' && p.status !== 'skipped'))
  const tally = planTally(plan)
  const days = useMemo(() => {
    const m = new Map<string, PlanItem[]>()
    for (const p of visible) m.set(p.post_date, [...(m.get(p.post_date) ?? []), p])
    return [...m.entries()]
  }, [visible])

  const toInput = (d: Draft) => ({ post_date: d.post_date, post_time: d.post_time || null, content_type: d.content_type, title: d.title, offer: d.offer || null })

  return (
    <section aria-labelledby="plan-heading" className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-border/60">
        <h2 id="plan-heading" className="inline-flex items-center gap-1.5 text-xs font-semibold">
          <CalendarDays className="h-3.5 w-3.5" /> Content plan
        </h2>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {tally.posted}/{tally.total} posted · {tally.scheduled} scheduled · {tally.ready} ready · {tally.to_make} to make
        </span>
        <div className="ml-auto flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <input type="checkbox" checked={showPast} onChange={e => setShowPast(e.target.checked)} /> Show past
          </label>
          {canManage && (
            <button onClick={() => { setAdding(v => !v); setEditing(null) }}
              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] font-medium hover:bg-secondary">
              <Plus className="h-3 w-3" /> Add post
            </button>
          )}
        </div>
      </div>

      {adding && (
        <div className="px-4 py-2.5 border-b border-border/60 bg-secondary/30">
          <PlanForm initial={draftOf(undefined, today)} busy={busy} label="Add" onCancel={() => setAdding(false)}
            onSave={d => { setAdding(false); run(() => addGrowthPlanItem(brandId, toInput(d)), 'Post added') }} />
        </div>
      )}

      {days.length === 0 ? (
        <p className="px-4 py-4 text-xs text-muted-foreground">Nothing planned{showPast ? '' : ' from last week on'}.</p>
      ) : days.map(([date, items]) => (
        <div key={date} className="border-t border-border/60 first:border-t-0">
          <p className={`px-4 pt-2 text-[11px] font-semibold ${date === today ? 'text-primary' : date < today ? 'text-muted-foreground' : ''}`}>
            {date === today ? 'Today · ' : ''}{dayLabel(date)}
          </p>
          {items.map(p => editing === p.id ? (
            <div key={p.id} className="px-4 py-2 bg-secondary/30">
              <PlanForm initial={draftOf(p)} busy={busy} label="Save" onCancel={() => setEditing(null)}
                onSave={d => { setEditing(null); run(() => updateGrowthPlanItem(brandId, p.id, toInput(d)), 'Saved') }} />
            </div>
          ) : (
            <div key={p.id} className="group flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5">
              <span className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{formatPlanTime(p.post_time) || '—'}</span>
              <span className="w-20 shrink-0 text-[11px] text-muted-foreground">{PLAN_TYPE_LABEL[p.content_type]}</span>
              <span className="min-w-0 flex-1">
                <span className={`block text-sm ${p.status === 'skipped' ? 'line-through text-muted-foreground' : ''}`}>{p.title}</span>
                {p.offer && <span className="block text-[11px] text-muted-foreground">{p.offer}</span>}
              </span>
              {canManage ? (
                <Select value={p.status} aria-label={`Status of ${p.title}`}
                  onChange={e => run(() => updateGrowthPlanItem(brandId, p.id, { status: e.target.value }))}
                  className={`h-7 w-28 rounded-md border border-input bg-background px-2 text-xs ${STATUS_TONE[p.status]}`}>
                  {PLAN_STATUSES.map(s => <option key={s} value={s}>{PLAN_STATUS_LABEL[s]}</option>)}
                </Select>
              ) : (
                <span className={`w-28 text-xs ${STATUS_TONE[p.status]}`}>{PLAN_STATUS_LABEL[p.status]}</span>
              )}
              {canManage && (
                <span className="flex gap-1.5 opacity-60 group-hover:opacity-100">
                  <button onClick={() => { setEditing(p.id); setAdding(false) }} aria-label={`Edit ${p.title}`}
                    className="text-muted-foreground hover:text-foreground"><Pencil className="h-3.5 w-3.5" /></button>
                  <button onClick={() => setRemoving(p)} aria-label={`Remove ${p.title}`}
                    className="text-muted-foreground hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>
                </span>
              )}
            </div>
          ))}
        </div>
      ))}

      {removing && (
        <ConfirmDialog
          title="Remove this post from the plan?"
          body={removing.title}
          confirmLabel="Remove"
          danger
          onCancel={() => setRemoving(null)}
          onConfirm={() => { const id = removing.id; setRemoving(null); run(() => removeGrowthPlanItem(brandId, id), 'Removed') }}
        />
      )}
    </section>
  )
}
