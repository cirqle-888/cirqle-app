'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, CheckCircle2, Database, HardDrive, RefreshCw, Timer } from 'lucide-react'
import Header from '@/components/layout/header'
import {
  R2_FREE_STORAGE_BYTES, SUPABASE_FREE_DATABASE_BYTES, SUPABASE_FREE_STORAGE_BYTES,
  formatBytes, formatCount, pressureOf, shareOf, usageLabel, type Pressure,
} from '@/lib/system-status/limits'

export interface SystemSnapshot {
  measuredAt: string
  database: { bytes: number } | null
  buckets: { bucket: string; public: boolean; fileSizeLimit: number | null; files: number; bytes: number }[]
  tables: { table: string; rows: number; bytes: number }[]
  /** Why the storage and database figures are missing, when they are. */
  statusError: string | null
  r2: {
    configured: boolean
    bucket: string | null
    usage: { objects: number; bytes: number; complete: boolean } | null
  }
  chatFiles: { supabase: { files: number; bytes: number }; r2: { files: number; bytes: number } }
  jobs: { name: string; ranAt: string; ok: boolean | null; error: string | null }[]
}

const BAR: Record<Pressure, string> = {
  fine: 'bg-emerald-500',
  watch: 'bg-amber-500',
  tight: 'bg-red-500',
}
const TEXT: Record<Pressure, string> = {
  fine: 'text-emerald-600 dark:text-emerald-400',
  watch: 'text-amber-600 dark:text-amber-400',
  tight: 'text-red-600 dark:text-red-400',
}

function Meter({ label, used, allowed, note }: { label: string; used: number; allowed: number; note?: string }) {
  const pressure = pressureOf(used, allowed)
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{label}</span>
        <span className={`text-sm font-semibold tabular-nums ${TEXT[pressure]}`}>{formatBytes(used)}</span>
      </div>
      <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className={`h-full rounded-full transition-[width] ${BAR[pressure]}`} style={{ width: `${shareOf(used, allowed) * 100}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{note ?? usageLabel(used, allowed)}</p>
    </div>
  )
}

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-card p-5">
      <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
        <span className="text-muted-foreground">{icon}</span>{title}
      </h2>
      {children}
    </section>
  )
}

function timeAgo(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (!Number.isFinite(minutes)) return '—'
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  return `${Math.round(hours / 24)} days ago`
}

export default function SystemClient({ snapshot }: { snapshot: SystemSnapshot }) {
  const router = useRouter()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = () => { setRefreshing(true); router.refresh(); setTimeout(() => setRefreshing(false), 1200) }
  return (
    <>
      <Header title="System status" subtitle="Storage, database and background jobs" actions={
        <button onClick={refresh} disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
        </button>
      } />
      <SystemBody snapshot={snapshot} />
    </>
  )
}

/** The page below its header. */
export function SystemBody({ snapshot }: { snapshot: SystemSnapshot }) {

  const bucketBytes = snapshot.buckets.reduce((sum, b) => sum + b.bytes, 0)
  const bucketFiles = snapshot.buckets.reduce((sum, b) => sum + b.files, 0)
  const buckets = [...snapshot.buckets].sort((a, b) => b.bytes - a.bytes)
  const staleJobs = snapshot.jobs.filter(j => j.ok === false).length

  return (
      <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-6">
        {snapshot.statusError && (
          <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <p className="font-medium">Storage and database figures are not available yet.</p>
              <p className="mt-1 text-muted-foreground">
                Run the migration <code className="rounded bg-muted px-1 py-0.5 text-xs">supabase/migrations/20261203120000_system_status.sql</code>,
                which adds the function this page reads. Everything else below is live.
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Reported: {snapshot.statusError}</p>
            </div>
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Supabase storage" icon={<HardDrive className="h-4 w-4" />}>
            <Meter label="All buckets" used={bucketBytes} allowed={SUPABASE_FREE_STORAGE_BYTES}
              note={`${usageLabel(bucketBytes, SUPABASE_FREE_STORAGE_BYTES)} · ${formatCount(bucketFiles)} files`} />
            <ul className="mt-4 space-y-2">
              {buckets.length === 0 && <li className="text-xs text-muted-foreground">No figures to show.</li>}
              {buckets.map(b => (
                <li key={b.bucket} className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="min-w-0 truncate">
                    {b.bucket}
                    {b.public && <span className="ml-1.5 rounded bg-muted px-1 py-px text-[10px] uppercase tracking-wide text-muted-foreground">public</span>}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(b.bytes)} · {formatCount(b.files)}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Database" icon={<Database className="h-4 w-4" />}>
            {snapshot.database
              ? <Meter label="Database size" used={snapshot.database.bytes} allowed={SUPABASE_FREE_DATABASE_BYTES} />
              : <p className="text-xs text-muted-foreground">Not available.</p>}
            <p className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">Largest tables</p>
            <ul className="space-y-2">
              {snapshot.tables.length === 0 && <li className="text-xs text-muted-foreground">No figures to show.</li>}
              {snapshot.tables.slice(0, 8).map(t => (
                <li key={t.table} className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="min-w-0 truncate">{t.table}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(t.bytes)} · ~{formatCount(t.rows)} rows</span>
                </li>
              ))}
            </ul>
            {snapshot.tables.length > 0 && (
              <p className="mt-2 text-[11px] text-muted-foreground">Row counts are the database&apos;s own estimate, not an exact count.</p>
            )}
          </Card>

          <Card title="Heavy files (Cloudflare R2)" icon={<HardDrive className="h-4 w-4" />}>
            {!snapshot.r2.configured ? (
              <p className="text-xs leading-5 text-muted-foreground">
                Not set up. Chat files are capped at 10 MB and all of them go to Supabase storage above.
                Setting up R2 raises that to 200 MB — see <code className="rounded bg-muted px-1 py-0.5">docs/R2_LARGE_FILES.md</code>.
              </p>
            ) : snapshot.r2.usage === null ? (
              <div className="flex items-start gap-2 text-xs leading-5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <p>
                  Set up as <strong>{snapshot.r2.bucket}</strong>, but it could not be read just now. Check the keys and
                  that the token still allows reading this bucket.
                </p>
              </div>
            ) : (
              <>
                <Meter label={snapshot.r2.bucket ?? 'Bucket'} used={snapshot.r2.usage.bytes} allowed={R2_FREE_STORAGE_BYTES}
                  note={`${usageLabel(snapshot.r2.usage.bytes, R2_FREE_STORAGE_BYTES)} · ${formatCount(snapshot.r2.usage.objects)} files`} />
                {!snapshot.r2.usage.complete && (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    More files than this page reads in one go — the figure is a floor, not the total.
                  </p>
                )}
              </>
            )}
            <div className="mt-4 border-t border-border pt-3">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">Chat attachments</p>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span>Up to 10 MB, in Supabase</span>
                <span className="tabular-nums text-muted-foreground">{formatBytes(snapshot.chatFiles.supabase.bytes)} · {formatCount(snapshot.chatFiles.supabase.files)}</span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-3 text-xs">
                <span>Heavier, in R2</span>
                <span className="tabular-nums text-muted-foreground">{formatBytes(snapshot.chatFiles.r2.bytes)} · {formatCount(snapshot.chatFiles.r2.files)}</span>
              </div>
            </div>
          </Card>

          <Card title="Background jobs" icon={<Timer className="h-4 w-4" />}>
            {snapshot.jobs.length === 0 ? (
              <p className="text-xs text-muted-foreground">No job has reported a run yet.</p>
            ) : (
              <>
                <p className={`mb-3 text-sm font-semibold ${staleJobs ? TEXT.tight : TEXT.fine}`}>
                  {staleJobs ? `${staleJobs} job${staleJobs === 1 ? '' : 's'} failed on its last run` : 'All jobs last ran cleanly'}
                </p>
                <ul className="space-y-2">
                  {snapshot.jobs.map(job => (
                    <li key={job.name} className="flex items-baseline justify-between gap-3 text-xs">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {job.ok === false
                          ? <AlertTriangle className="h-3 w-3 shrink-0 text-red-500" />
                          : <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />}
                        <span className="truncate">{job.name}</span>
                      </span>
                      <span className="shrink-0 text-muted-foreground">{timeAgo(job.ranAt)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>

        <p className="text-center text-[11px] text-muted-foreground">
          Measured {timeAgo(snapshot.measuredAt)}. Allowances shown are the free plans&apos; — Supabase 500 MB database and 1 GB storage, R2 10 GB.
        </p>
      </div>
  )
}
