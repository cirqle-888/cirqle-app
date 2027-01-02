'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Plus, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { btn, dateLabel, inputCls } from '@/components/employees/bits'
import { nameFor } from '@/lib/utils/employee-display'
import { todayISO } from '@/lib/utils/local-date'
import {
  CREDIT_KIND_LABEL, balanceWords, inrText, overSettledNote, signOf,
  type EmployeeCreditSummary,
} from '@/lib/finance/employee-credit'
import { addEmployeeCreditLine, type AddCreditInput } from '@/app/(dashboard)/dashboard/employees/credit/actions'

export const BALANCE_TONE: Record<'owes' | 'owed' | 'clear', string> = {
  owes: 'text-amber-700 dark:text-amber-300',
  owed: 'text-sky-700 dark:text-sky-300',
  clear: 'text-emerald-700 dark:text-emerald-300',
}

const ADDABLE: { kind: AddCreditInput['kind']; hint: string }[] = [
  { kind: 'given', hint: 'The company gave this person money that should come back.' },
  { kind: 'returned', hint: 'This person gave back credit they had taken.' },
  { kind: 'paid_for_company', hint: 'This person paid a company bill with their own money, or lent the company cash.' },
  { kind: 'paid_back', hint: 'The company paid this person back.' },
]

/** What the profile needs to show a person's credit. */
export interface EmployeeCreditView {
  summary: EmployeeCreditSummary | undefined
  canAdd: boolean
  gaveNotSetUp: boolean
  error: string | null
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
    }).catch(() => ({ ok: false as const, error: 'No answer from the server. Check the list before you try again: it may have been saved.' }))
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    router.refresh()
    onClose()
  }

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
              {ADDABLE.map(({ kind }) => (
                <button key={kind} type="button" aria-pressed={form.kind === kind}
                  disabled={gaveNotSetUp && (kind === 'paid_for_company' || kind === 'paid_back')}
                  onClick={() => setForm(f => ({ ...f, kind }))}
                  className={`rounded-lg px-2 py-2 text-[13px] font-medium transition-colors disabled:opacity-40 ${form.kind === kind ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:text-foreground'}`}>
                  {CREDIT_KIND_LABEL[kind]}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{ADDABLE.find(a => a.kind === form.kind)?.hint}</p>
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
            {form.kind === 'given' || form.kind === 'returned'
              ? 'A Credit Given or Credit Return entry in the Cash Book already shows here. Add it here only if it is not in the Cash Book, or it is counted twice.'
              : 'This only records who owes whom. The bill or the payment itself still goes in the Cash Book, once.'}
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

function Part({ label, detail, value }: { label: string; detail?: string | null; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="min-w-0 text-muted-foreground">
        {label}
        {detail && <span className="block text-[11px]">{detail}</span>}
      </dt>
      <dd className="shrink-0 font-medium tabular-nums text-foreground">{inrText(value)}</dd>
    </div>
  )
}

/** Who owes whom, and the two or three figures it comes from. Plain rows, so it fits the profile's narrow column. */
export function CreditBreakdown({ s, withBalance = true }: { s: EmployeeCreditSummary | undefined; withBalance?: boolean }) {
  const bal = balanceWords(s?.balanceInr ?? 0)
  const check = s ? overSettledNote(s) : null
  return (
    <div>
      {withBalance && <p className={`mb-2 text-base font-semibold ${BALANCE_TONE[bal.tone]}`}>{bal.text}</p>}
      {s && (
        <dl className="space-y-1.5 text-sm">
          <Part label="Took from company" value={s.tookOpenInr}
            detail={s.tookSettledInr > 0 ? `${inrText(s.tookInr)} taken, ${inrText(s.tookSettledInr)} settled` : null} />
          {s.advanceOpenInr > 0 && <Part label="Salary advance" value={s.advanceOpenInr} detail="Taken back from the payslip" />}
          <Part label="Gave to company" value={s.gaveOpenInr}
            detail={s.gavePaidBackInr > 0 ? `${inrText(s.gaveInr)} given, ${inrText(s.gavePaidBackInr)} paid back` : null} />
        </dl>
      )}
      {check && <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">{check}</p>}
    </div>
  )
}

/** Every line, newest first. + raises what the person owes the company, − lowers it. */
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
              <p className="break-words text-xs text-muted-foreground">{dateLabel(l.date) ?? l.date}{l.notes ? ` · ${l.notes}` : ''}</p>
            </div>
            <span className={`shrink-0 font-medium tabular-nums ${plus ? BALANCE_TONE.owes : BALANCE_TONE.owed}`}
              title={plus ? 'Raises what this person owes the company' : 'Lowers what this person owes the company'}>
              {`${plus ? '+' : '−'}${inrText(Math.abs(l.amountInr))}`}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** The profile's Credit section body. */
export function EmployeeCreditSection({ employeeId, cqid, view }: { employeeId: string; cqid: string; view: EmployeeCreditView }) {
  const [adding, setAdding] = useState(false)
  if (view.error) return <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{view.error}</p>
  return (
    <div className="space-y-3">
      <CreditBreakdown s={view.summary} />
      {view.canAdd && (
        <button type="button" onClick={() => setAdding(true)} className={btn.secondary}><Plus className="h-4 w-4" /> Add credit entry</button>
      )}
      {view.canAdd && view.gaveNotSetUp && <p className="text-xs text-muted-foreground">“Gave to company” turns on after a one-time database update.</p>}
      {view.summary && <CreditStatement s={view.summary} />}
      {adding && <AddCreditDialog people={[{ id: employeeId, cqid }]} fixedId={employeeId} gaveNotSetUp={view.gaveNotSetUp} onClose={() => setAdding(false)} />}
    </div>
  )
}
