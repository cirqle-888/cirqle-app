'use client'

/**
 * Month close: the three things done every month, in order, in one place.
 *
 *   1. Check   — is any finished work still without a contribution?
 *   2. Review  — everyone's pay side by side, with last month's beside it
 *   3. Pay     — tick who to pay, pick the account, one confirmation
 *
 * It adds no rule of its own. Paying goes through the same Mark Paid as the
 * button on each card (the server works the amount out again for every
 * payslip), one after another, and reports each one that did not go through.
 */
import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowRight, Check, CheckCircle, Loader2, Mail, X, Zap } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'

export interface CloseRow {
  /** Payslip id; null when this person has no payslip for the month yet. */
  payrollId: string | null
  employeeId: string
  label: string
  status: 'paid' | 'pending' | 'none'
  base: number
  rewards: number
  /** Corrections + ownership. */
  extras: number
  deductions: number
  /** Kept back for later, not in `net`. */
  held: number
  net: number
  /** What the previous month paid, or null when it has no payslip. */
  lastNet: number | null
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

/** A net that moved a lot since last month deserves a second look. */
export function bigChange(net: number, lastNet: number | null): boolean {
  if (lastNet == null) return false
  const diff = Math.abs(net - lastNet)
  return diff >= 1000 && diff >= Math.max(net, lastNet) * 0.3
}

interface Props {
  monthLabel: string
  rows: CloseRow[]
  missingCount: number
  checkHref: string
  showAmounts: boolean
  canPay: boolean
  bankAccounts: { id: string; name: string }[]
  paidFromId: string
  onPaidFrom: (id: string) => void
  onGenerate: () => void
  /** Pay one payslip; resolves to an error message, or null when it was paid. */
  payOne: (payrollId: string) => Promise<string | null>
  onSendPayslips: () => void
  onOpenEmployee: (employeeId: string) => void
}

export function MonthClose(p: Props) {
  const [open, setOpen] = useState(false)
  const pending = p.rows.filter(r => r.status === 'pending')
  const paid = p.rows.filter(r => r.status === 'paid')
  const none = p.rows.filter(r => r.status === 'none')
  const pendingTotal = pending.reduce((s, r) => s + r.net, 0)
  const allPaid = p.rows.length > 0 && pending.length === 0 && none.length === 0

  const step = (n: number, done: boolean) => (
    <span className={`w-5 h-5 rounded-full grid place-items-center text-[11px] font-semibold shrink-0 ${done
      ? 'bg-green-500/15 text-green-600 dark:text-green-400' : 'bg-foreground/[0.06] text-muted-foreground'}`}>
      {done ? <Check className="w-3 h-3" /> : n}
    </span>
  )

  return (
    <>
      <div className="bg-card border border-border rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2.5 text-[13px]">
        <span className="text-xs font-semibold text-muted-foreground uppercase">Month close</span>

        <a href={p.checkHref} className="flex items-center gap-2 hover:underline">
          {step(1, p.missingCount === 0)}
          {p.missingCount === 0
            ? <span>Contributions complete</span>
            : <span className="text-amber-700 dark:text-amber-400">{p.missingCount} finished task{p.missingCount !== 1 ? 's' : ''} without contribution</span>}
        </a>

        {none.length > 0 ? (
          <button onClick={p.onGenerate} className="flex items-center gap-2 hover:underline">
            {step(2, false)}
            <span>Generate {none.length} payslip{none.length !== 1 ? 's' : ''}</span>
            <Zap className="w-3.5 h-3.5 text-primary" />
          </button>
        ) : p.rows.length === 0 ? null : (
          <button onClick={() => setOpen(true)} className="flex items-center gap-2 hover:underline">
            {step(2, allPaid)}
            <span>
              {allPaid ? `All ${paid.length} paid`
                : `Review and pay ${pending.length}${p.showAmounts ? ` · ${inr(pendingTotal)}` : ''}`}
            </span>
            {!allPaid && <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />}
          </button>
        )}

        {paid.length > 0 && (
          <button onClick={p.onSendPayslips} className="flex items-center gap-2 hover:underline">
            {step(3, false)}
            <span>Send payslips ({paid.length})</span>
            <Mail className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
        )}
      </div>

      {open && <ReviewAndPay {...p} onClose={() => setOpen(false)} />}
    </>
  )
}

function ReviewAndPay(p: Props & { onClose: () => void }) {
  const payable = useMemo(() => p.rows.filter(r => r.status === 'pending' && r.payrollId), [p.rows])
  const [picked, setPicked] = useState<Set<string>>(() => new Set(payable.map(r => r.payrollId!)))
  const [confirming, setConfirming] = useState(false)
  const [paying, setPaying] = useState<{ done: number; total: number } | null>(null)
  const [failed, setFailed] = useState<Record<string, string>>({})

  const chosen = payable.filter(r => picked.has(r.payrollId!))
  const total = chosen.reduce((s, r) => s + r.net, 0)
  const toggle = (id: string) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const account = p.bankAccounts.find(a => a.id === p.paidFromId)?.name

  async function payAll() {
    setConfirming(false)
    const ids = chosen.map(r => r.payrollId!)
    setPaying({ done: 0, total: ids.length })
    const errors: Record<string, string> = {}
    // One after another: each payment re-reads the month, and two at once
    // would only make both slower.
    for (let i = 0; i < ids.length; i++) {
      const error = await p.payOne(ids[i])
      if (error) errors[ids[i]] = error
      setPaying({ done: i + 1, total: ids.length })
    }
    setFailed(errors)
    setPaying(null)
    setPicked(new Set(Object.keys(errors)))
  }

  const cell = 'px-2 py-2 text-right tabular-nums whitespace-nowrap'
  return (
    <ModalOverlay onClose={paying ? () => {} : p.onClose} sheetOnMobile>
      <div className="bg-secondary border border-foreground/15 rounded-t-2xl sm:rounded-2xl w-full max-w-3xl shadow-2xl max-h-[90dvh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-foreground/15">
          <div>
            <h2 className="font-semibold">Review and pay — {p.monthLabel}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Untick anyone to leave for later. Open a row to see the work behind it or hold part of it.</p>
          </div>
          <button onClick={p.onClose} disabled={!!paying} className="text-muted-foreground hover:text-foreground disabled:opacity-40" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-auto flex-1">
          <table className="w-full text-[12.5px]">
            <thead className="text-[11px] text-muted-foreground uppercase sticky top-0 bg-secondary">
              <tr>
                <th className="w-8" />
                <th className="px-2 py-2 text-left font-medium">Person</th>
                <th className={`${cell} font-medium`}>Base</th>
                <th className={`${cell} font-medium`}>Rewards</th>
                <th className={`${cell} font-medium`}>Other</th>
                <th className={`${cell} font-medium`}>Deduct</th>
                <th className={`${cell} font-medium`}>Net</th>
                <th className={`${cell} font-medium`}>Last month</th>
              </tr>
            </thead>
            <tbody>
              {p.rows.map(r => {
                const id = r.payrollId
                const flag = r.status !== 'none' && bigChange(r.net, r.lastNet)
                const money = (n: number, sign = '') => (p.showAmounts ? (n ? `${sign}${inr(n)}` : '—') : '•••')
                return (
                  <tr key={r.employeeId} className="border-t border-foreground/[0.06] hover:bg-foreground/[0.02]">
                    <td className="pl-4">
                      {r.status === 'pending' && id && (
                        <input type="checkbox" checked={picked.has(id)} disabled={!!paying || !p.canPay}
                          onChange={() => toggle(id)} aria-label={`Pay ${r.label}`} className="accent-emerald-600" />
                      )}
                      {r.status === 'paid' && <CheckCircle className="w-3.5 h-3.5 text-green-500" />}
                    </td>
                    <td className="px-2 py-2">
                      <button onClick={() => { p.onOpenEmployee(r.employeeId); p.onClose() }} className="font-medium hover:underline text-left">{r.label}</button>
                      {r.status === 'none' && <span className="ml-2 text-[11px] text-muted-foreground">no payslip yet</span>}
                      {r.held > 0 && <span className="ml-2 text-[11px] text-amber-700 dark:text-amber-400">{p.showAmounts ? `${inr(r.held)} held` : 'part held'}</span>}
                      {id && failed[id] && <p className="text-[11px] text-red-500 mt-0.5">{failed[id]}</p>}
                    </td>
                    <td className={cell}>{money(r.base)}</td>
                    <td className={cell}>{money(r.rewards)}</td>
                    <td className={cell}>{p.showAmounts ? (r.extras ? `${r.extras < 0 ? '−' : '+'}${inr(Math.abs(r.extras))}` : '—') : '•••'}</td>
                    <td className={cell}>{money(r.deductions, '−')}</td>
                    <td className={`${cell} font-semibold`}>
                      {flag && <AlertTriangle className="inline w-3 h-3 text-amber-500 mr-1 -mt-0.5" aria-label="Very different from last month" />}
                      {r.status === 'none' ? '—' : p.showAmounts ? inr(r.net) : '•••'}
                    </td>
                    <td className={`${cell} text-muted-foreground`}>{r.lastNet == null ? '—' : p.showAmounts ? inr(r.lastNet) : '•••'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {p.canPay && payable.length > 0 && (
          <div className="px-5 py-3 border-t border-foreground/15 flex flex-wrap items-center gap-3">
            {p.bankAccounts.length > 0 && (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                Paid from
                <Select value={p.paidFromId} onChange={e => p.onPaidFrom(e.target.value)} disabled={!!paying}
                  className="bg-background border border-foreground/15 rounded-lg px-2 py-1.5 text-[13px]">
                  {p.bankAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </Select>
              </label>
            )}
            <div className="ml-auto flex items-center gap-2">
              {paying ? (
                <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" /> Paying {paying.done + 1 > paying.total ? paying.total : paying.done + 1} of {paying.total}…
                </span>
              ) : confirming ? (
                <>
                  <span className="text-[13px]">
                    Pay {chosen.length} {chosen.length === 1 ? 'person' : 'people'}{p.showAmounts ? ` · ${inr(total)}` : ''}{account ? ` from ${account}` : ''}? Each is added to the Cash Book, dated today.
                  </span>
                  <button onClick={() => setConfirming(false)} className="px-3 py-2 rounded-lg border border-foreground/15 text-[13px]">Cancel</button>
                  <button onClick={payAll} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold">Yes, pay</button>
                </>
              ) : (
                <button onClick={() => setConfirming(true)} disabled={chosen.length === 0}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold disabled:opacity-40">
                  Pay {chosen.length} selected{p.showAmounts ? ` · ${inr(total)}` : ''}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </ModalOverlay>
  )
}
