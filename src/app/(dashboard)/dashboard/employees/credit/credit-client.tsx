'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, ExternalLink, Plus } from 'lucide-react'
import Header from '@/components/layout/header'
import { btn } from '@/components/employees/bits'
import { AddCreditDialog, CreditStatement, CreditTotals } from '@/components/employees/credit-panel'
import { nameFor } from '@/lib/utils/employee-display'
import { balanceWords, type EmployeeCreditSummary } from '@/lib/finance/employee-credit'

const inr = (v: number) => `₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const TONE = {
  owes: 'text-amber-700 dark:text-amber-300',
  owed: 'text-sky-700 dark:text-sky-300',
  clear: 'text-emerald-700 dark:text-emerald-300',
} as const

export default function CreditClient({ summaries, people, canAdd, gaveNotSetUp, error }: {
  summaries: EmployeeCreditSummary[]
  people: { id: string; cqid: string; archived: boolean }[]
  canAdd: boolean
  gaveNotSetUp: boolean
  error: string | null
}) {
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [showSettled, setShowSettled] = useState(false)
  const cqidOf = useMemo(() => new Map(people.map(p => [p.id, p.cqid])), [people])

  const rows = summaries.filter(s => showSettled || s.tookOpenInr !== 0 || s.gaveOpenInr !== 0)
  const settledCount = summaries.length - summaries.filter(s => s.tookOpenInr !== 0 || s.gaveOpenInr !== 0).length
  const totals = useMemo(() => summaries.reduce((t, s) => ({
    took: t.took + s.tookOpenInr, gave: t.gave + s.gaveOpenInr,
  }), { took: 0, gave: 0 }), [summaries])

  return (
    <>
      <Header title="Employee credit" />
      <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-2xl text-sm text-muted-foreground">
            For each employee: money they took from the company, money they gave the company (paid a bill or lent cash), and who owes whom.
          </p>
          {canAdd && <button type="button" onClick={() => setAdding(true)} className={btn.primary}><Plus className="h-4 w-4" /> Add credit entry</button>}
        </div>

        {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4 text-sm">{error}</div>}
        {gaveNotSetUp && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
            “Gave to company” entries need a one-time database update (migration 20270102150000_employee_paid_for_company.sql). Until then only credit taken from the company shows here.
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Employees still hold (took, not returned)</p>
            <p className="text-lg font-semibold tabular-nums">{inr(totals.took)}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">Company still owes employees (gave, not paid back)</p>
            <p className="text-lg font-semibold tabular-nums">{inr(totals.gave)}</p>
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead className="bg-secondary/40 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Employee</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Took (open)</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Gave (open)</th>
                <th className="px-4 py-2.5 font-medium">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.length === 0 && (
                <tr><td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">No open credit. {canAdd ? 'Use “Add credit entry” to record one.' : ''}</td></tr>
              )}
              {rows.map(s => {
                const cqid = cqidOf.get(s.employeeId) ?? '—'
                const bal = balanceWords(s.balanceInr)
                const isOpen = open === s.employeeId
                return [
                  <tr key={s.employeeId} className="cursor-pointer hover:bg-secondary/30" onClick={() => setOpen(isOpen ? null : s.employeeId)}>
                    <td className="px-4 py-3">
                      <button type="button" aria-expanded={isOpen} className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        {nameFor(cqid)}
                      </button>
                      {nameFor(cqid) !== cqid && <span className="ml-1.5 text-xs text-muted-foreground">{cqid}</span>}
                    </td>
                    <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell">{inr(s.tookOpenInr)}</td>
                    <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell">{inr(s.gaveOpenInr)}</td>
                    <td className={`px-4 py-3 font-medium ${TONE[bal.tone]}`}>{bal.text}</td>
                  </tr>,
                  isOpen && (
                    <tr key={`${s.employeeId}-open`}>
                      <td colSpan={4} className="space-y-3 bg-secondary/10 px-4 py-4">
                        <CreditTotals s={s} />
                        <CreditStatement s={s} />
                        <Link href={`/dashboard/employees/${s.employeeId}#credit`} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                          Open profile <ExternalLink className="h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  ),
                ]
              })}
            </tbody>
          </table>
        </div>
        {settledCount > 0 && (
          <button type="button" onClick={() => setShowSettled(v => !v)} className={btn.ghost}>
            {showSettled ? 'Hide' : 'Show'} {settledCount} fully settled {settledCount === 1 ? 'person' : 'people'}
          </button>
        )}
        <p className="text-xs text-muted-foreground">
          Drawings and salary adjustments are still done from HR & Payroll → Credits → Settle. Entries here do not add Cash Book entries.
        </p>
      </div>

      {adding && (
        <AddCreditDialog
          people={people.filter(p => !p.archived)}
          gaveNotSetUp={gaveNotSetUp}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  )
}
