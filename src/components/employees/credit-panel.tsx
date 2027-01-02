'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Plus, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { btn, inputCls } from '@/components/employees/bits'
import { nameFor } from '@/lib/utils/employee-display'
import { todayISO } from '@/lib/utils/local-date'
import {
  CREDIT_KIND_LABEL, balanceWords, signOf,
  type EmployeeCreditSummary,
} from '@/lib/finance/employee-credit'
import { addEmployeeCreditLine, type AddCreditInput } from '@/app/(dashboard)/dashboard/employees/credit/actions'

const inr = (v: number) => `₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

const TONE: Record<'owes' | 'owed' | 'clear', string> = {
  owes: 'text-amber-700 dark:text-amber-300',
  owed: 'text-sky-700 dark:text-sky-300',
  clear: 'text-emerald-700 dark:text-emerald-300',
}

const KIND_HINT: Record<AddCreditInput['kind'], string> = {
  given: 'The company gave this person money (credit or loan) that should come back.',
  returned: 'This person paid back credit they took.',
  paid_for_company: 'This person paid a company bill from their own money, or lent the company cash.',
  paid_back: 'The company paid this person back for what they gave.',
}

export interface CreditPerson { id: string; cqid: string }

/** The add form, for one fixed person or with a picker. */
export function AddCreditDialog({ people, fixedId, gaveNotSetUp, onClose }: {
  people: CreditPerson[]; fixedId?: string; gaveNotSetUp: boolean; onClose: () => void
}) {
  const router = useRouter()
  const [form, setForm] = useState<{ employeeId: string; kind: AddCreditInput['kind']; amount: string; date: string; notes: string }>({
    employeeId: fixedId ?? '', kind: 'given', amount: '', date: todayISO(), notes: '',
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    const r = await addEmployeeCreditLine({
      employeeId: form.employeeId, kind: form.kind, amount: parseFloat(form.amount) || 0, date: form.date, notes: form.notes,
    }).catch(() => ({ ok: false as const, error: 'No answer from the server. Try again.' }))
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    router.refresh()
    onClose()
  }

  const kinds: AddCreditInput['kind'][] = ['given', 'returned', 'paid_for_company', 'paid_back']
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="w-full max-w-md rounded-t-2xl sm:rounded-2xl bg-card border border-border shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-semibold">Add credit entry</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          {!fixedId && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Employee</span>
              <Select required value={form.employeeId} onChange={e => setForm(f => ({ ...f, employeeId: e.target.value }))} className={inputCls}>
                <option value="">Choose…</option>
                {people.map(p => <option key={p.id} value={p.id}>{nameFor(p.cqid)}{nameFor(p.cqid) !== p.cqid ? ` (${p.cqid})` : ''}</option>)}
              </Select>
            </label>
          )}
          <fieldset>
            <legend className="mb-1 text-xs font-medium text-muted-foreground">What happened</legend>
            <div className="grid grid-cols-2 gap-2">
              {kinds.map(k => {
                const off = gaveNotSetUp && (k === 'paid_for_company' || k === 'paid_back')
                return (
                  <button key={k} type="button" disabled={off} aria-pressed={form.kind === k}
                    onClick={() => setForm(f => ({ ...f, kind: k }))}
                    className={`rounded-lg px-2 py-2 text-[13px] font-medium transition-colors disabled:opacity-40 ${form.kind === k ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:text-foreground'}`}>
                    {CREDIT_KIND_LABEL[k]}
                  </button>
                )
              })}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{KIND_HINT[form.kind]}</p>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Amount (₹)</span>
              <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={form.amount}
                onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} className={inputCls} placeholder="0.00" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Date</span>
              <input type="date" required value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} className={inputCls} />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Note</span>
            <input type="text" maxLength={500} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} className={inputCls} placeholder="What it was for (optional)" />
          </label>
          <p className="rounded-lg bg-secondary/60 px-3 py-2 text-xs text-muted-foreground">
            This only records who owes whom. It does not add a Cash Book entry. If the same money is already a credit entry in the Cash Book, do not add it here too, or it is counted twice.
          </p>
          {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className={`${btn.secondary} flex-1`}>Cancel</button>
            <button type="submit" disabled={busy} className={`${btn.primary} flex-1`}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </div>
    </ModalOverlay>
  )
}

/** Three numbers: still with the person, still owed to them, and the balance. */
export function CreditTotals({ s }: { s: EmployeeCreditSummary | undefined }) {
  const took = s?.tookOpenInr ?? 0
  const gave = s?.gaveOpenInr ?? 0
  const bal = balanceWords(s?.balanceInr ?? 0)
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      <div className="rounded-xl border border-border p-3">
        <p className="text-xs text-muted-foreground">Took from company</p>
        <p className="mt-0.5 text-lg font-semibold tabular-nums">{inr(took)}</p>
        <p className="text-[11px] text-muted-foreground">{inr(s?.tookInr ?? 0)} taken, {inr(s?.tookSettledInr ?? 0)} settled</p>
      </div>
      <div className="rounded-xl border border-border p-3">
        <p className="text-xs text-muted-foreground">Gave to company</p>
        <p className="mt-0.5 text-lg font-semibold tabular-nums">{inr(gave)}</p>
        <p className="text-[11px] text-muted-foreground">{inr(s?.gaveInr ?? 0)} given, {inr(s?.gavePaidBackInr ?? 0)} paid back</p>
      </div>
      <div className="rounded-xl border border-border p-3">
        <p className="text-xs text-muted-foreground">Balance</p>
        <p className={`mt-0.5 text-base font-semibold ${TONE[bal.tone]}`}>{bal.text}</p>
      </div>
    </div>
  )
}

/** Every line, newest first, with the running effect on what the person owes. */
export function CreditStatement({ s }: { s: EmployeeCreditSummary | undefined }) {
  if (!s || s.lines.length === 0) return <p className="py-4 text-center text-sm text-muted-foreground">No credit entries yet.</p>
  return (
    <ul className="divide-y divide-border rounded-xl border border-border">
      {s.lines.map(l => {
        const plus = signOf(l.kind) > 0
        return (
          <li key={l.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-foreground">{CREDIT_KIND_LABEL[l.kind]}</p>
              <p className="text-xs text-muted-foreground">{l.date}{l.notes ? ` · ${l.notes}` : ''}</p>
            </div>
            <span className={`shrink-0 tabular-nums font-medium ${plus ? 'text-amber-700 dark:text-amber-300' : 'text-sky-700 dark:text-sky-300'}`}
              title={plus ? 'Raises what this person owes the company' : 'Lowers what this person owes the company'}>
              {plus ? '+' : '−'}{inr(l.amountInr)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** The profile's Credit section body. */
export function EmployeeCreditSection({ employeeId, cqid, summary, canAdd, gaveNotSetUp, error }: {
  employeeId: string; cqid: string; summary: EmployeeCreditSummary | undefined; canAdd: boolean; gaveNotSetUp: boolean; error: string | null
}) {
  const [adding, setAdding] = useState(false)
  if (error) return <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>
  return (
    <div className="space-y-3">
      <CreditTotals s={summary} />
      {canAdd && (
        <button type="button" onClick={() => setAdding(true)} className={btn.secondary}><Plus className="h-4 w-4" /> Add credit entry</button>
      )}
      {gaveNotSetUp && <p className="text-xs text-muted-foreground">“Gave to company” entries turn on after a one-time database update.</p>}
      <CreditStatement s={summary} />
      {adding && <AddCreditDialog people={[{ id: employeeId, cqid }]} fixedId={employeeId} gaveNotSetUp={gaveNotSetUp} onClose={() => setAdding(false)} />}
    </div>
  )
}
