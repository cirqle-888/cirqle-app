'use client'

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from 'react'
import Link from 'next/link'
import { ArrowLeft, FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react'
import { DateFilter, type DateFilterValue } from '@/components/ui/date-filter'
import { dateFilterWindows } from '@/lib/analytics/window'
import { monthRunsOfWindows } from '@/lib/units/strip-months'
import { onlyUnit, rupees, summaryText, type ReportLine, type ReportUnit, type UnitReport } from '@/lib/units/report'
import type { LoadedReport } from '@/lib/units/report-load'
import { Card, Stat, Table } from '../../finance/profit-sharing/_components'
import { td, tdNum } from '../../finance/profit-sharing/_format'
import { unitReportFor } from './actions'

/** Coming back to the page after this long reads the figures again. */
const STALE_MS = 5 * 60_000

const round = (n: number) => Math.round(n * 100) / 100
const signTone = (n: number) => (n < 0 ? 'text-red-600 dark:text-red-400' : n > 0 ? 'text-emerald-600 dark:text-emerald-400' : '')
const color = (u: ReportUnit) => u.color ?? '#7c3aed'
const readAtLabel = (iso: string) => new Date(iso).toLocaleString('en-IN', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
})

export default function ReportClient({ first }: { first: LoadedReport }) {
  const [filter, setFilter] = useState<DateFilterValue>(null)
  const [data, setData] = useState(first)
  const [unitId, setUnitId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<'pdf' | 'excel' | null>(null)
  const [pending, startTransition] = useTransition()
  const asked = useRef(0)

  const load = useCallback((next: DateFilterValue) => {
    const turn = ++asked.current
    setError(null)
    startTransition(async () => {
      try {
        const res = await unitReportFor(monthRunsOfWindows(dateFilterWindows(next)))
        if (turn !== asked.current) return // a later pick has taken over
        if (res.ok) setData(res.data)
        else setError(res.error)
      } catch {
        if (turn === asked.current) setError('Could not load the report. Try again.')
      }
    })
  }, [])

  // The report follows the books: opening it reads them, and so does coming
  // back to a tab that was left open. No timer runs while nobody is looking.
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible' && Date.now() - Date.parse(data.readAt) > STALE_MS) load(filter)
    }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [data.readAt, filter, load])

  const report = onlyUnit(data.report, unitId)
  const single = report.units.length === 1 ? report.units[0] : null
  const departments = report.units.filter(u => u.kind !== 'brand')
  const brands = report.units.filter(u => u.kind === 'brand')
  // A file must match the page it was made from: none while it is changing or failed.
  const ready = !pending && !error

  const save = async (kind: 'pdf' | 'excel') => {
    setSaving(kind)
    try {
      const files = await import('./report-files')
      const input = { report, periodLabel: data.periodLabel, readAtLabel: readAtLabel(data.readAt) }
      if (kind === 'pdf') await files.saveReportPdf(input)
      else await files.saveReportExcel(input)
    } catch (e) {
      console.error('[units] report file:', e)
      setError(`Could not make the ${kind === 'pdf' ? 'PDF' : 'Excel file'}. Try again.`)
    } finally {
      setSaving(null)
    }
  }

  const chip = (active: boolean) => `whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${active
    ? 'gradient-bg text-white' : 'border border-border bg-card text-muted-foreground hover:text-foreground'}`
  const button = 'inline-flex h-[30px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium hover:bg-secondary disabled:opacity-50'

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/dashboard/units" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" /> Departments &amp; Brands
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <DateFilter value={filter} onChange={v => { setFilter(v); load(v) }} compact />
          <button type="button" className={button} onClick={() => load(filter)} disabled={pending} aria-label="Refresh the figures">
            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} <span className="hidden sm:inline">Refresh</span>
          </button>
          <button type="button" className={button} onClick={() => save('excel')} disabled={!ready || !!saving}>
            {saving === 'excel' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />} Excel
          </button>
          <button type="button" className={button} onClick={() => save('pdf')} disabled={!ready || !!saving}>
            {saving === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />} PDF
          </button>
        </div>
      </div>

      <div className="flex gap-1.5 overflow-x-auto hide-scrollbar" role="group" aria-label="Show">
        <button type="button" aria-pressed={!unitId} className={chip(!unitId)} onClick={() => setUnitId(null)}>All</button>
        {data.report.units.map(u => (
          <button key={u.id} type="button" aria-pressed={unitId === u.id} className={chip(unitId === u.id)} onClick={() => setUnitId(u.id)}>
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: color(u) }} />{u.name}
          </button>
        ))}
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-xs text-red-700 dark:text-red-300">{error}</p>}

      <div className={`space-y-5 ${pending ? 'opacity-60' : ''}`}>
        <Card
          title={single ? `${single.name}: ${data.periodLabel}` : `Summary: ${data.periodLabel}`}
          subtitle={`Updated ${readAtLabel(data.readAt)}. Whole months, money received.`}
        >
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat label="Revenue" value={rupees(report.total.revenueInr)} />
              <Stat label="Expenses" value={rupees(report.total.expenseInr)} />
              <Stat label={report.total.resultInr < 0 ? 'Net loss' : 'Net profit'} value={rupees(report.total.resultInr)}
                tone={report.total.resultInr < 0 ? 'bad' : report.total.resultInr > 0 ? 'good' : 'muted'} />
              <Stat label="Billed, not received" value={rupees(report.total.waitingInr)} hint="Not in the revenue" tone="muted" />
            </div>
            <p className="text-sm text-muted-foreground">{summaryText(report).join(' ')}</p>
          </div>
        </Card>

        {!single && departments.length > 0 && <UnitTable title="Departments" units={departments} report={report} />}
        {!single && brands.length > 0 && <UnitTable title="Brands" units={brands} report={report} />}

        {!single && (
          <Card title="Result by department and brand"
            subtitle={report.units.some(u => u.profitSharePct != null)
              ? 'Each bar is its profit; the percentage is its share of the total profit.'
              : 'Right is profit, left is loss. Shares of the total profit show once none is at a loss.'}>
            <ResultBars units={report.units} />
          </Card>
        )}

        <Ownership units={report.units} />

        <div className={`grid gap-4 ${single ? '' : 'md:grid-cols-2'}`}>
          {report.units.map(u => (
            <Card key={u.id} title={<span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: color(u) }} />{u.name}</span>}>
              <div className={`grid gap-4 ${single ? 'sm:grid-cols-2' : ''}`}>
                <Lines title="Revenue from" lines={u.clients} total={u.revenueInr} empty="Nothing received in this period." />
                <Lines title="Expenses" lines={u.expenses} total={u.expenseInr} empty="No expenses in this period." />
              </div>
            </Card>
          ))}
        </div>

        {(report.autoPlacedInr > 0 || report.unplaced.count > 0 || report.noUnitRevenueInr > 0) && (
          <div className="space-y-1 rounded-lg border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
            {report.autoPlacedInr > 0 && (
              <p>{rupees(report.autoPlacedInr)} of this was placed automatically from the Cash Book (salaries by contribution, shared costs equally) and is not confirmed yet.{' '}
                <Link href="/dashboard/units/allocate" className="font-medium text-primary hover:underline">Check and confirm</Link></p>
            )}
            {report.unplaced.count > 0 && (
              <p>{report.unplaced.count} Cash Book {report.unplaced.count === 1 ? 'entry' : 'entries'} ({rupees(report.unplaced.amountInr)}) could not be placed and {report.unplaced.count === 1 ? 'is' : 'are'} not in this report.{' '}
                <Link href="/dashboard/units/allocate" className="font-medium text-primary hover:underline">Place {report.unplaced.count === 1 ? 'it' : 'them'}</Link></p>
            )}
            {report.noUnitRevenueInr > 0 && (
              <p>{rupees(report.noUnitRevenueInr)} was received on invoices in no department and is not in this report.{' '}
                <Link href="/dashboard/units" className="font-medium text-primary hover:underline">Assign the invoices</Link></p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const Num = ({ children }: { children: ReactNode }) => <span className="block text-right">{children}</span>

function UnitTable({ title, units, report }: { title: string; units: ReportUnit[]; report: UnitReport }) {
  const sum = (f: (u: ReportUnit) => number) => round(units.reduce((t, u) => t + f(u), 0))
  const share = report.total.revenueInr > 0 && units.every(u => u.revenueSharePct != null)
    ? Math.round((sum(u => u.revenueInr) / report.total.revenueInr) * 1000) / 10 : null
  const rows = units.map(u => ({ key: u.id, name: u.name, dot: color(u), revenue: u.revenueInr, expense: u.expenseInr, result: u.resultInr, share: u.revenueSharePct, total: false }))
  if (units.length > 1) rows.push({ key: 'total', name: 'Total', dot: '', revenue: sum(u => u.revenueInr), expense: sum(u => u.expenseInr), result: sum(u => u.resultInr), share, total: true })
  const pct = (v: number | null) => (v == null ? '—' : `${v}%`)
  const name = (r: (typeof rows)[number]) => (
    <span className="flex min-w-0 items-center gap-2">
      {r.dot && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.dot }} />}<span className="truncate">{r.name}</span>
    </span>
  )
  return (
    <Card title={title} subtitle="Contribution is the share of all revenue.">
      <div className="hidden sm:block">
        <Table head={['Name', <Num key="r">Revenue</Num>, <Num key="e">Expenses</Num>, <Num key="n">Net profit / loss</Num>, <Num key="c">Contribution</Num>]}>
          {rows.map(r => (
            <tr key={r.key} className={r.total ? 'border-t-2 border-border font-semibold' : 'border-b border-border/60 last:border-0'}>
              <td className={`${td} font-medium`}>{name(r)}</td>
              <td className={tdNum}>{rupees(r.revenue)}</td>
              <td className={tdNum}>{rupees(r.expense)}</td>
              <td className={`${tdNum} font-medium ${signTone(r.result)}`}>{rupees(r.result)}</td>
              <td className={tdNum}>{pct(r.share)}</td>
            </tr>
          ))}
        </Table>
      </div>
      {/* A phone is too narrow for five columns: one block for each instead. */}
      <ul className="divide-y divide-border/60 sm:hidden">
        {rows.map(r => (
          <li key={r.key} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-center justify-between gap-3 text-sm font-semibold">
              {name(r)}<span className={`shrink-0 tabular-nums ${signTone(r.result)}`}>{rupees(r.result)}</span>
            </div>
            <dl className="mt-1.5 grid grid-cols-3 gap-2 text-xs">
              {([['Revenue', rupees(r.revenue)], ['Expenses', rupees(r.expense)], ['Contribution', pct(r.share)]] as const).map(([label, value]) => (
                <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{value}</dd></div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Ownership({ units }: { units: ReportUnit[] }) {
  const rows = units.flatMap(u => (u.partners.length ? u.partners : [null]).map((p, i) => ({
    key: `${u.id}-${p?.cqid ?? 'none'}`, unit: u.name, first: i === 0,
    partner: p ? p.cqid : 'Cirqle (no agreement set)', share: p ? `${p.sharePct}%` : '—', amount: p ? p.amountInr : u.resultInr,
  })))
  return (
    <Card title="Ownership" subtitle="Each partner's part of the result, by the agreement. A loss is shared the same way as a profit.">
      <div className="hidden sm:block">
        <Table head={['Department / brand', 'Partner', <Num key="o">Ownership</Num>, <Num key="s">Share of result</Num>]}>
          {rows.map(r => (
            <tr key={r.key} className="border-b border-border/60 last:border-0">
              <td className={`${td} font-medium`}>{r.first ? r.unit : ''}</td>
              <td className={td}>{r.partner}</td>
              <td className={tdNum}>{r.share}</td>
              <td className={`${tdNum} font-medium ${signTone(r.amount)}`}>{rupees(r.amount)}</td>
            </tr>
          ))}
        </Table>
      </div>
      <ul className="text-sm sm:hidden">
        {rows.map(r => (
          <li key={r.key} className={r.first ? 'border-t border-border/60 pt-2 first:border-0 first:pt-0' : ''}>
            {r.first && <p className="font-semibold">{r.unit}</p>}
            <div className="flex items-baseline justify-between gap-3 pb-2">
              <span className="text-muted-foreground">{r.partner}{r.share !== '—' ? ` · ${r.share}` : ''}</span>
              <span className={`shrink-0 tabular-nums font-medium ${signTone(r.amount)}`}>{rupees(r.amount)}</span>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** Bars from a middle line: profit to the right, loss to the left. */
function ResultBars({ units }: { units: ReportUnit[] }) {
  const most = Math.max(1, ...units.map(u => Math.abs(u.resultInr)))
  const anyLoss = units.some(u => u.resultInr < 0)
  const anyProfit = units.some(u => u.resultInr > 0)
  const both = anyLoss && anyProfit
  return (
    <ul className="space-y-3">
      {units.map(u => {
        const width = (Math.abs(u.resultInr) / most) * (both ? 50 : 100)
        const left = both ? (u.resultInr < 0 ? 50 - width : 50) : anyLoss ? 100 - width : 0
        return (
          <li key={u.id}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate">{u.name}</span>
              <span className={`shrink-0 tabular-nums font-medium ${signTone(u.resultInr)}`}>
                {rupees(u.resultInr)}{u.profitSharePct != null ? ` · ${u.profitSharePct}%` : ''}
              </span>
            </div>
            <div className="relative h-3 rounded bg-secondary" aria-hidden>
              {both && <span className="absolute inset-y-0 left-1/2 w-px bg-border" />}
              <span className={`absolute inset-y-0 rounded ${u.resultInr < 0 ? 'bg-red-500' : 'bg-emerald-500'}`}
                style={{ left: `${left}%`, width: `${width}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Lines({ title, lines, total, empty }: { title: string; lines: ReportLine[]; total: number; empty: string }) {
  return (
    <div>
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      {lines.length === 0 ? <p className="py-2 text-sm text-muted-foreground">{empty}</p> : (
        <ul className="divide-y divide-border/60 text-sm">
          {lines.map(l => (
            <li key={l.label} className="flex items-baseline justify-between gap-3 py-1.5">
              <span className="min-w-0 break-words">{l.label}</span><span className="shrink-0 tabular-nums">{rupees(l.amountInr)}</span>
            </li>
          ))}
          <li className="flex items-baseline justify-between gap-3 py-1.5 font-semibold"><span>Total</span><span className="tabular-nums">{rupees(total)}</span></li>
        </ul>
      )}
    </div>
  )
}
