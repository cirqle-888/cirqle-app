'use client'

/**
 * Admin dashboard — "Units": each of Cirqle's units with its income and
 * result, a way into its workspace and Focus mode, and Cirqle HQ.
 * Reads a streamed promise for this month (see page.tsx); renders nothing
 * when there are no units or the read failed.
 *
 * The date filter is the shared one (Tasks, Contributions). A unit's figures
 * are per calendar month, so a filter that is not whole months shows the
 * whole months it touches, and says so.
 */

import { use, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { ArrowRight, Building2, CheckCircle2, Loader2, Maximize2 } from 'lucide-react'
import type { UnitsStrip } from '@/lib/units/dashboard-strip'
import { DateFilter, type DateFilterValue } from '@/components/ui/date-filter'
import { dateFilterWindows } from '@/lib/analytics/window'
import { coversWholeMonths, monthRunsOfWindows } from '@/lib/units/strip-months'
import { unitsStripFor } from './units-strip-actions'
import { fmt } from './dashboard-utils'

const signed = (n: number) => `${n < 0 ? '−' : ''}${fmt(Math.abs(n))}`

export function UnitsStripSkeleton() {
  return <div className="h-[132px] animate-pulse rounded-2xl border border-border bg-card/50" aria-hidden />
}

export default function UnitsStripPanel({ promise }: { promise: Promise<UnitsStrip | null> }) {
  const first = use(promise)
  const [filter, setFilter] = useState<DateFilterValue>({ type: 'thisMonth' })
  const [picked, setPicked] = useState<UnitsStrip | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const asked = useRef(0)

  if (!first) return null
  const strip = picked ?? first
  const windows = dateFilterWindows(filter)
  const rounded = !coversWholeMonths(windows)

  const change = (next: DateFilterValue) => {
    setFilter(next)
    setError(null)
    const turn = ++asked.current
    startTransition(async () => {
      try {
        const res = await unitsStripFor(monthRunsOfWindows(dateFilterWindows(next)))
        if (turn !== asked.current) return              // a later pick has taken over
        if (!res.ok) { setError(res.error); return }
        if (res.data) setPicked(res.data)
        else setError('No units to show for this period.')
      } catch {
        if (turn === asked.current) setError('Could not load the units for this period. Try again.')
      }
    })
  }

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-label="Units">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Units</h2>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {strip.monthLabel}{rounded && !pending && !error ? ' · whole months' : ''}{strip.noUnitIncomeInr > 0 ? ` · ${fmt(strip.noUnitIncomeInr)} collected in no unit` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pending && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Loading" />}
          <DateFilter value={filter} onChange={change} compact />
          <Link href="/dashboard/units/hq" className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary">
            <Building2 className="h-3.5 w-3.5" /> Cirqle HQ
          </Link>
        </div>
      </div>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className={`grid gap-2 sm:grid-cols-2 lg:grid-cols-3 ${pending ? 'opacity-60' : ''}`}>
        {strip.units.map(u => (
          <div key={u.slug} className="rounded-xl border border-border bg-background/50 p-3">
            <div className="flex items-start justify-between gap-2">
              <Link href={`/dashboard/units/${u.slug}`} className="group min-w-0">
                <span className="flex items-center gap-2 text-sm font-medium group-hover:underline">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: u.color ?? '#7c3aed' }} />
                  <span className="truncate">{u.name}</span>
                </span>
                <span className="text-[11px] text-muted-foreground">{u.kind}{u.startsLabel ? ` · starts ${u.startsLabel}` : ''}</span>
              </Link>
              <Link href={`/dashboard/units/${u.slug}?focus=1`} aria-label={`Focus mode for ${u.name}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-secondary">
                <Maximize2 className="h-3 w-3" /> Focus
              </Link>
            </div>
            <div className="mt-2 flex items-end justify-between gap-2">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Income</div>
                <div className="text-sm font-semibold tabular-nums">{fmt(u.incomeInr)}</div>
              </div>
              <div className="text-right">
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{u.resultInr < 0 ? 'Loss' : 'Result'}{u.startsLabel ? ' (preview)' : ''}</div>
                <div className={`text-sm font-semibold tabular-nums ${u.resultInr < 0 ? 'text-red-600 dark:text-red-400' : u.resultInr > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>{signed(u.resultInr)}</div>
              </div>
            </div>
            {strip.doneLoaded !== false && (
              <Link href={`/dashboard/units/${u.slug}?tab=work${strip.workMonth ? `&month=${strip.workMonth}` : ''}`}
                className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-muted-foreground hover:text-foreground">
                <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> Done work</span>
                <span className="tabular-nums">
                  <span className="font-semibold text-foreground">{u.doneCount ?? 0}</span> {(u.doneCount ?? 0) === 1 ? 'task' : 'tasks'}
                  {(u.doneCount ?? 0) > 0 ? ` · ${fmt(u.doneValueInr ?? 0)}` : ''}
                </span>
              </Link>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
        <Link href="/dashboard/units" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          All units <ArrowRight className="h-3 w-3" />
        </Link>
        <Link href="/dashboard/units/report" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          Profit &amp; Loss report <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
    </section>
  )
}
