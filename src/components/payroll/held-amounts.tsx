'use client'

/**
 * "Held for later" in the employee's payroll window: what has been kept back
 * from a payslip, a way to let each one go, and a small form to hold another.
 * The rules live in lib/payroll/holds.ts; this only shows and asks.
 */
import { useState } from 'react'
import { Loader2, PauseCircle } from 'lucide-react'

export interface HeldItem { key: string; amount: number; note: string; fromLabel: string; payslipPaid: boolean }
export interface HoldDraft { amount: string; note: string }

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

export function HeldAmounts({ held, canHold, payable, draft, onDraft, onHold, onRelease }: {
  held: HeldItem[]
  /** A pending payslip exists for the month on screen and the viewer may pay. */
  canHold: boolean
  payable: number
  /** null = form closed. Owned by the parent so a "Hold" beside a job can fill it. */
  draft: HoldDraft | null
  onDraft: (d: HoldDraft | null) => void
  onHold: (amount: number, note: string) => Promise<string | null>
  onRelease: (key: string) => Promise<string | null>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!held.length && !canHold) return null

  const run = async (id: string, work: () => Promise<string | null>) => {
    setBusy(id); setError(null)
    const failure = await work()
    setBusy(null)
    if (failure) setError(failure)
    return !failure
  }

  return (
    <div>
      <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3 flex items-center gap-1.5">
        <PauseCircle className="w-3.5 h-3.5" /> Held for later
        {held.length > 0 && (
          <span className="ml-auto text-[11px] normal-case font-semibold tabular-nums text-amber-700 dark:text-amber-400">
            {inr(held.reduce((s, h) => s + h.amount, 0))}
          </span>
        )}
      </h3>
      <div className="space-y-2">
        {held.map(h => (
          <div key={h.key} className="flex items-center gap-3 bg-amber-500/[0.06] border border-amber-500/20 rounded-lg px-3 py-2">
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium truncate">{h.note || 'Held amount'}</p>
              <p className="text-[10px] text-muted-foreground/80 mt-0.5">
                kept back from {h.fromLabel} · {h.payslipPaid ? 'waiting, not on any payslip' : 'that payslip is not paid yet'}
              </p>
            </div>
            <span className="text-xs font-semibold tabular-nums shrink-0">{inr(h.amount)}</span>
            <button
              disabled={busy !== null}
              onClick={() => run(h.key, () => onRelease(h.key))}
              title={h.payslipPaid ? 'Adds it to the next unpaid payslip' : 'Puts it back on this payslip'}
              className="shrink-0 text-[11px] font-medium px-2.5 py-1 rounded-md border border-foreground/15 hover:bg-foreground/[0.05] disabled:opacity-50">
              {busy === h.key ? <Loader2 className="w-3 h-3 animate-spin" /> : h.payslipPaid ? 'Pay now' : 'Remove hold'}
            </button>
          </div>
        ))}

        {canHold && !draft && (
          <button onClick={() => { setError(null); onDraft({ amount: '', note: '' }) }}
            className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline">
            + Hold an amount from this payslip
          </button>
        )}
        {canHold && draft && (
          <form
            className="flex flex-wrap items-center gap-2 bg-foreground/[0.02] border border-foreground/[0.06] rounded-lg p-2"
            onSubmit={async e => {
              e.preventDefault()
              if (await run('new', () => onHold(Number(draft.amount), draft.note))) onDraft(null)
            }}>
            <input autoFocus type="number" min="1" step="0.01" max={payable || undefined} required placeholder="Amount"
              value={draft.amount} onChange={e => onDraft({ ...draft, amount: e.target.value })}
              className="w-24 bg-background border border-foreground/15 rounded-md px-2 py-1.5 text-xs tabular-nums" />
            <input type="text" required maxLength={200} placeholder="For what — e.g. the job or client"
              value={draft.note} onChange={e => onDraft({ ...draft, note: e.target.value })}
              className="flex-1 min-w-[10rem] bg-background border border-foreground/15 rounded-md px-2 py-1.5 text-xs" />
            <button type="submit" disabled={busy !== null}
              className="text-[11px] font-semibold px-3 py-1.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 disabled:opacity-50">
              {busy === 'new' ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Hold'}
            </button>
            <button type="button" onClick={() => onDraft(null)} className="text-[11px] text-muted-foreground hover:text-foreground px-1">Cancel</button>
            <p className="basis-full text-[10px] text-muted-foreground/80">
              Taken off this payslip and kept here until you choose “Pay now”. {payable > 0 && `Up to ${inr(payable)}.`}
            </p>
          </form>
        )}
        {error && <p className="text-[11px] text-red-500">{error}</p>}
      </div>
    </div>
  )
}
