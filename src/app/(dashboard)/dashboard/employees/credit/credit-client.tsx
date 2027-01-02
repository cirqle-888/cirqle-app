'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'
import Header from '@/components/layout/header'
import { btn } from '@/components/employees/bits'
import { AddCreditDialog, BALANCE_TONE, CreditBreakdown, CreditStatement } from '@/components/employees/credit-panel'
import { nameFor } from '@/lib/utils/employee-display'
import { balanceWords, hasOpenCredit, inrText, type EmployeeCreditSummary } from '@/lib/finance/employee-credit'

export default function CreditClient({ summaries, people, canAdd, unattributedInr, gaveNotSetUp, error }: {
  summaries: EmployeeCreditSummary[]
  people: { id: string; cqid: string; archived: boolean }[]
  canAdd: boolean
  unattributedInr: number
  gaveNotSetUp: boolean
  error: string | null
}) {
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [showSettled, setShowSettled] = useState(false)
  const cqidOf = useMemo(() => new Map(people.map(p => [p.id, p.cqid])), [people])

  const active = summaries.filter(hasOpenCredit)
  const rows = showSettled ? summaries : active
  const settledCount = summaries.length - active.length
  const took = active.reduce((t, s) => t + s.tookOpenInr + s.advanceOpenInr, 0)
  const gave = active.reduce((t, s) => t + s.gaveOpenInr, 0)
  const anyAdvance = active.some(s => s.advanceOpenInr > 0)
  const columns = anyAdvance ? 5 : 4

  return (
    <>
      <Header title="Employee credit" />
      <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-2xl text-sm text-muted-foreground">
            What each employee took from the company, what they gave it (paid a bill or lent cash), and who owes whom.
          </p>
          {canAdd && !error && <button type="button" onClick={() => setAdding(true)} className={btn.primary}><Plus className="h-4 w-4" /> Add credit entry</button>}
        </div>

        {/* A failed read shows the reason and no figures: an empty list would read as "nobody owes anything". */}
        {error ? (
          <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4 text-sm">{error} Reload the page to try again.</div>
        ) : (
          <>
            {gaveNotSetUp && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                “Gave to company” turns on after a one-time database update (20270102150000_employee_paid_for_company.sql). Until then this page shows only what employees took.
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-border bg-card p-3">
                <p className="text-xs text-muted-foreground">Employees took, still open</p>
                <p className="text-lg font-semibold tabular-nums">{inrText(took)}</p>
              </div>
              <div className="rounded-xl border border-border bg-card p-3">
                <p className="text-xs text-muted-foreground">Employees gave, still open</p>
                <p className="text-lg font-semibold tabular-nums">{inrText(gave)}</p>
              </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-border bg-card">
              <table className="w-full text-sm">
                <thead className="bg-secondary/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Employee</th>
                    <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Took</th>
                    {anyAdvance && <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Salary advance</th>}
                    <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Gave</th>
                    <th className="px-4 py-2.5 font-medium">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.length === 0 && (
                    <tr><td colSpan={columns} className="px-4 py-10 text-center text-muted-foreground">No open credit.{canAdd ? ' Use “Add credit entry” to record one.' : ''}</td></tr>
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
                        <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell">{inrText(s.tookOpenInr)}</td>
                        {anyAdvance && <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell">{inrText(s.advanceOpenInr)}</td>}
                        <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell">{inrText(s.gaveOpenInr)}</td>
                        <td className={`px-4 py-3 font-medium ${BALANCE_TONE[bal.tone]}`}>{bal.text}</td>
                      </tr>,
                      isOpen && (
                        <tr key={`${s.employeeId}-open`}>
                          <td colSpan={columns} className="bg-secondary/10 px-4 py-4">
                            <div className="max-w-xl space-y-3">
                              {/* The row above already says the balance. */}
                              <CreditBreakdown s={s} withBalance={false} />
                              <CreditStatement s={s} />
                              <Link href={`/dashboard/employees/${s.employeeId}#credit`} className="inline-block text-xs font-medium text-primary hover:underline">Open profile</Link>
                            </div>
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
              {unattributedInr !== 0 && `${inrText(unattributedInr)} more credit has no employee recorded on it, so it is not in this list: see HR & Payroll → Credits. `}
              To turn credit into salary or owner drawings, use HR & Payroll → Credits → Settle.
            </p>
          </>
        )}
      </div>

      {adding && (
        <AddCreditDialog people={people.filter(p => !p.archived)} gaveNotSetUp={gaveNotSetUp} onClose={() => setAdding(false)} />
      )}
    </>
  )
}
