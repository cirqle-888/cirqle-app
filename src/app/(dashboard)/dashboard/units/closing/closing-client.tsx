'use client'

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from 'react'
import Link from 'next/link'
import { AlertTriangle, ArrowLeft, FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react'
import { closingBasis, exactRupees, openPoints, type ClosingReport, type ClosingUnit } from '@/lib/units/closing'
import type { LoadedClosing } from '@/lib/units/closing-load'
import { rupees } from '@/lib/units/report'
import Select from '@/components/ui/select'
import { Card, Stat, Table } from '../../finance/profit-sharing/_components'
import { td, tdNum } from '../../finance/profit-sharing/_format'
import { closingFor } from './actions'

/** Coming back to the page after this long reads the figures again. */
const STALE_MS = 60_000
const EVERYONE = 'everyone'

const readAtLabel = (iso: string) => new Date(iso).toLocaleString('en-IN', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
})
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const total = <T,>(list: readonly T[], f: (x: T) => number) => Math.round(list.reduce((t, x) => t + f(x), 0) * 100) / 100

/** A month is settled with the unit whose profit is shared: that one opens first. */
const firstUnit = (r: ClosingReport) => (r.units.find(u => u.people.filter(p => p.sharePct != null).length > 1) ?? r.units[0])?.id ?? EVERYONE

export default function ClosingClient({ first }: { first: LoadedClosing }) {
  const [data, setData] = useState(first)
  const [month, setMonth] = useState(first.report.month)
  const [view, setView] = useState(() => firstUnit(first.report))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<'pdf' | 'excel' | null>(null)
  const [pending, startTransition] = useTransition()
  const asked = useRef(0)

  const load = useCallback((next: string) => {
    const turn = ++asked.current
    setError(null)
    startTransition(async () => {
      try {
        const res = await closingFor(next)
        if (turn !== asked.current) return // a later pick has taken over
        if (res.ok) setData(res.data)
        else setError(res.error)
      } catch {
        if (turn === asked.current) setError('Could not load the report. Try again.')
      }
    })
  }, [])

  // Contributions are usually added in another tab: coming back reads them.
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible' && Date.now() - Date.parse(data.readAt) > STALE_MS) load(month)
    }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [data.readAt, month, load])

  const { report } = data
  const unit = view === EVERYONE ? null : report.units.find(u => u.id === view) ?? report.units.find(u => u.id === firstUnit(report)) ?? null
  // A file must match the page it was made from: none while it is changing or failed.
  const ready = !pending && !error

  const save = async (kind: 'pdf' | 'excel') => {
    setSaving(kind)
    try {
      const files = await import('./closing-files')
      const input = { report, unit, periodLabel: data.periodLabel, readAtLabel: readAtLabel(data.readAt) }
      if (kind === 'pdf') await files.saveClosingPdf(input)
      else await files.saveClosingExcel(input)
    } catch (e) {
      console.error('[units] closing file:', e)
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
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Select aria-label="Month" value={month} onChange={e => { setMonth(e.target.value); load(e.target.value) }}
            className="h-[30px] min-w-0 flex-1 rounded-lg border border-border bg-card px-2 text-xs font-medium sm:w-40 sm:flex-none">
            {data.months.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </Select>
          <button type="button" className={button} onClick={() => load(month)} disabled={pending} aria-label="Refresh the figures">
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
        {report.units.map(u => (
          <button key={u.id} type="button" aria-pressed={unit?.id === u.id} className={chip(unit?.id === u.id)} onClick={() => setView(u.id)}>
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: u.color ?? '#7c3aed' }} />{u.name}
          </button>
        ))}
        <button type="button" aria-pressed={!unit} className={chip(!unit)} onClick={() => setView(EVERYONE)}>Everyone</button>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-xs text-red-700 dark:text-red-300">{error}</p>}

      <div className={`space-y-5 ${pending ? 'opacity-60' : ''}`}>
        {unit
          ? <Unit unit={unit} title={`${unit.name}: ${data.periodLabel}`} updated={readAtLabel(data.readAt)} />
          : <Everyone report={report} title={`Everyone: ${data.periodLabel}`} updated={readAtLabel(data.readAt)} />}
        {report.noUnitTasks > 0 && (
          <p className="text-xs text-muted-foreground">{report.noUnitTasks} finished {report.noUnitTasks === 1 ? 'task is' : 'tasks are'} in no department or brand and not in this report.</p>
        )}
      </div>
    </div>
  )
}

const Num = ({ children }: { children: ReactNode }) => <span className="block text-right">{children}</span>

function Unit({ unit, title, updated }: { unit: ClosingUnit; title: string; updated: string }) {
  const open = openPoints(unit)
  return (
    <>
      {open.length > 0 && (
        <div className="flex gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold">Draft, not final yet</p>
            {open.map(o => <p key={o} className="text-muted-foreground">{o}</p>)}
            <p className="flex flex-wrap gap-x-4 text-xs font-medium text-primary">
              {unit.missing > 0 && <Link href="/dashboard/contributions" className="hover:underline">Add contributions</Link>}
              {unit.checkInvoices.length > 0 && <Link href="/dashboard/invoices" className="hover:underline">Open Invoices</Link>}
            </p>
          </div>
        </div>
      )}

      <Card title={title} subtitle={`Updated ${updated}. All work finished in the month, paid for or not.`}>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Stat label="Income from work done" value={rupees(unit.incomeInr)} />
          <Stat label="Expenses, with everyone's pay" value={rupees(unit.expenseInr)} />
          <Stat label={unit.profitInr < 0 ? 'Loss to share' : 'Profit to share'} value={rupees(unit.profitInr)} tone={unit.profitInr < 0 ? 'bad' : unit.profitInr > 0 ? 'good' : 'muted'} />
        </div>
      </Card>

      <People unit={unit} />

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Income">
          <Lines total={unit.incomeInr} empty="No finished work in this month." rows={unit.income.map(i => ({
            key: i.label, label: i.label, amount: i.amountInr,
            note: [i.tasks ? `${i.tasks} ${i.tasks === 1 ? 'task' : 'tasks'}` : '', i.invoices.length ? `${i.invoices.join(', ')} in full` : ''].filter(Boolean).join(' · '),
          }))} />
          <p className="mt-3 text-xs text-muted-foreground">A client in the wrong department?{' '}
            <Link href="/dashboard/units/access" className="font-medium text-primary hover:underline">Choose where it belongs</Link></p>
        </Card>
        <Card title="Expenses">
          <Lines total={unit.expenseInr} empty="No expenses in this month." rows={unit.expenses.map((e, i) => ({
            key: `${e.cqid}-${e.label}-${i}`, label: e.cqid ? `${e.cqid} · ${e.label}` : e.label, amount: e.amountInr, note: e.detail,
          }))} />
        </Card>
      </div>

      {unit.tasks.length > 0 && <Work unit={unit} />}

      <div className="space-y-1 rounded-lg border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
        {closingBasis(unit).map(b => <p key={b}>{b}</p>)}
      </div>
    </>
  )
}

function People({ unit }: { unit: ClosingUnit }) {
  const sum = { pay: total(unit.people, p => p.payInr), profit: total(unit.people, p => p.profitInr), all: total(unit.people, p => p.totalInr) }
  if (!unit.people.length) return null
  const share = (v: number | null) => (v == null ? '—' : `${v}%`)
  return (
    <Card title="What each person receives" subtitle={unit.people.some(p => p.sharePct != null)
      ? "Pay for the month's work, and each partner's share of the profit by the agreement."
      : "Pay for the month's work. No profit agreement is set here, so the profit is not shared out."}>
      <div className="hidden sm:block">
        <Table head={['Person', <Num key="p">Pay for work</Num>, <Num key="s">Profit share</Num>, <Num key="r">Share of profit</Num>, <Num key="t">Total</Num>]}>
          {unit.people.map(p => (
            <tr key={p.cqid} className="border-b border-border/60">
              <td className={`${td} font-medium`}>{p.cqid}</td>
              <td className={tdNum}>{exactRupees(p.payInr)}</td>
              <td className={tdNum}>{share(p.sharePct)}</td>
              <td className={tdNum}>{p.sharePct == null ? '—' : exactRupees(p.profitInr)}</td>
              <td className={`${tdNum} font-semibold`}>{exactRupees(p.totalInr)}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-border font-semibold">
            <td className={td}>Total</td><td className={tdNum}>{exactRupees(sum.pay)}</td><td className={tdNum} /><td className={tdNum}>{exactRupees(sum.profit)}</td><td className={tdNum}>{exactRupees(sum.all)}</td>
          </tr>
        </Table>
      </div>
      {/* A phone is too narrow for five columns: one block for each instead. */}
      <ul className="divide-y divide-border/60 sm:hidden">
        {unit.people.map(p => (
          <li key={p.cqid} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-baseline justify-between gap-3 text-sm font-semibold"><span>{p.cqid}</span><span className="tabular-nums">{exactRupees(p.totalInr)}</span></div>
            <dl className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              <div className="flex justify-between gap-3"><dt>Pay for work</dt><dd className="tabular-nums">{exactRupees(p.payInr)}</dd></div>
              {p.sharePct != null && <div className="flex justify-between gap-3"><dt>{p.sharePct}% of profit</dt><dd className="tabular-nums">{exactRupees(p.profitInr)}</dd></div>}
            </dl>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Work({ unit }: { unit: ClosingUnit }) {
  const clients = [...new Set(unit.tasks.map(t => t.client))]
  return (
    <Card title={`Work done (${unit.tasks.length})`} subtitle={unit.missing ? 'Tasks marked “No contribution” have nobody on them yet.' : 'Every task has its contributions.'}>
      <div className="space-y-4">
        {clients.map(c => (
          <div key={c}>
            <h3 className="text-xs font-semibold">{c}</h3>
            <ul className="divide-y divide-border/60">
              {unit.tasks.filter(t => t.client === c).map(t => (
                <li key={t.id} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
                  <div className="min-w-0">
                    <p className="break-words">{t.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {dayLabel(t.date)}{t.number != null ? ` · #${t.number}` : ''} ·{' '}
                      {t.missing ? <span className="font-medium text-amber-700 dark:text-amber-400">No contribution</span> : t.who.join(', ')}
                    </p>
                  </div>
                  <span className={`shrink-0 tabular-nums ${t.valueInr == null ? 'text-xs text-muted-foreground' : ''}`}>{t.valueInr == null ? `In ${t.invoice}` : exactRupees(t.valueInr)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  )
}

function Everyone({ report, title, updated }: { report: ClosingReport; title: string; updated: string }) {
  const open = report.units.filter(u => u.missing > 0)
  return (
    <>
      {open.length > 0 && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">Draft, not final yet.</span> Tasks with no contribution: {open.map(u => `${u.name} ${u.missing}`).join(', ')}.{' '}
          <Link href="/dashboard/contributions" className="font-medium text-primary hover:underline">Add contributions</Link>
        </p>
      )}
      <Card title={title} subtitle={`Updated ${updated}. Pay for the month's work in every department and brand, and partners' shares of profit.`}>
        {report.everyone.length === 0 ? <p className="text-sm text-muted-foreground">Nobody has pay in this month yet.</p> : (
          <ul className="divide-y divide-border/60">
            {report.everyone.map(p => (
              <li key={p.cqid} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-3 text-sm font-semibold"><span>{p.cqid}</span><span className="tabular-nums">{exactRupees(p.totalInr)}</span></div>
                <dl className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {p.parts.flatMap(x => [
                    x.payInr !== 0 && <div key={`${x.unit}-pay`} className="flex justify-between gap-3"><dt>{x.unit}: pay for work</dt><dd className="tabular-nums">{exactRupees(x.payInr)}</dd></div>,
                    x.profitInr !== 0 && <div key={`${x.unit}-profit`} className="flex justify-between gap-3"><dt>{x.unit}: share of {x.profitInr < 0 ? 'loss' : 'profit'}</dt><dd className="tabular-nums">{exactRupees(x.profitInr)}</dd></div>,
                  ])}
                </dl>
              </li>
            ))}
            <li className="flex items-baseline justify-between gap-3 pt-3 text-sm font-semibold"><span>Total</span><span className="tabular-nums">{exactRupees(total(report.everyone, p => p.totalInr))}</span></li>
          </ul>
        )}
      </Card>
    </>
  )
}

function Lines({ rows, total: sum, empty }: { rows: { key: string; label: string; note: string; amount: number }[]; total: number; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="divide-y divide-border/60 text-sm">
      {rows.map(r => (
        <li key={r.key} className="flex items-baseline justify-between gap-3 py-1.5 first:pt-0">
          <span className="min-w-0 break-words">{r.label}{r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}</span>
          <span className="shrink-0 tabular-nums">{exactRupees(r.amount)}</span>
        </li>
      ))}
      <li className="flex items-baseline justify-between gap-3 py-1.5 font-semibold"><span>Total</span><span className="tabular-nums">{exactRupees(sum)}</span></li>
    </ul>
  )
}
