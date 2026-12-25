'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { CorrectionView } from '@/lib/employees/load'
import { CORRECTION_LABEL, type CorrectionField } from '@/lib/employees/corrections'
import { cancelCorrection, reviewCorrection, submitCorrection } from '@/app/(dashboard)/dashboard/employees/actions'
import { PhoneField, phoneDraft, phoneFromDraft } from './phone-field'
import { SectionCard, StatusPill, btn, dateLabel, inputCls, timeAgo } from './bits'

const STATUS: Record<CorrectionView['status'], { label: string; tone: 'neutral' | 'good' | 'bad' }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  approved: { label: 'Approved', tone: 'good' },
  rejected: { label: 'Declined', tone: 'bad' },
}

function show(f: CorrectionField, v: string | null): string {
  if (!v) return 'empty'
  return f === 'date_of_birth' ? dateLabel(v) ?? v : v
}

/**
 * "Request a correction" for the person themselves, and the review for those
 * allowed to approve. The original values stay in force until approval.
 */
export function CorrectionsSection({ mode, corrections, current, readOnly }: {
  mode: 'self' | 'review'
  corrections: CorrectionView[]
  /** The person's current values, for prefilling the request form (self only). */
  current?: { phone: string | null; dateOfBirth: string | null; emergencyName: string | null; emergencyPhone: string | null }
  readOnly?: boolean
}) {
  const router = useRouter()
  const pending = corrections.find(c => c.status === 'pending')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [phone, setPhone] = useState(phoneDraft(current?.phone))
  const [dob, setDob] = useState(current?.dateOfBirth ?? '')
  const [eName, setEName] = useState(current?.emergencyName ?? '')
  const [ePhone, setEPhone] = useState(phoneDraft(current?.emergencyPhone))
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [stale, setStale] = useState(false)

  const send = async () => {
    setMsg(null)
    const p1 = phoneFromDraft(phone); if (!p1.ok) return setMsg({ ok: false, text: `Phone: ${p1.error}` })
    const p2 = phoneFromDraft(ePhone); if (!p2.ok) return setMsg({ ok: false, text: `Emergency phone: ${p2.error}` })
    // Only fields that differ from what is stored are sent.
    const proposed: Record<string, string | null> = {}
    if ((p1.value ?? null) !== (current?.phone ?? null)) proposed.phone = p1.value
    if ((dob || null) !== (current?.dateOfBirth ?? null)) proposed.date_of_birth = dob || null
    if ((eName.trim() || null) !== (current?.emergencyName ?? null)) proposed.emergency_contact_name = eName.trim() || null
    if ((p2.value ?? null) !== (current?.emergencyPhone ?? null)) proposed.emergency_contact_phone = p2.value
    if (!Object.keys(proposed).length) return setMsg({ ok: false, text: 'Change at least one detail first.' })
    setBusy(true)
    const r = await submitCorrection(proposed, note).catch(() => ({ ok: false as const, error: 'No answer from the server. Try again.' }))
    setBusy(false)
    if (!r.ok) return setMsg({ ok: false, text: r.error })
    setOpen(false); setNote('')
    setMsg({ ok: true, text: 'Sent. Your details stay as they are until it is approved.' })
    router.refresh()
  }

  const cancel = async (id: string) => {
    setBusy(true)
    const r = await cancelCorrection(id).catch(() => ({ ok: false as const, error: 'Try again.' }))
    setBusy(false)
    setMsg(r.ok ? { ok: true, text: 'Request cancelled.' } : { ok: false, text: r.error })
    router.refresh()
  }

  const review = async (id: string, decision: 'approve' | 'decline', applyDespiteChanges = false) => {
    setBusy(true); setMsg(null)
    const r = await reviewCorrection(id, decision, { reason, applyDespiteChanges }).catch(() => ({ ok: false as const, error: 'No answer from the server. Try again.' }))
    setBusy(false)
    if (!r.ok) {
      if ('conflict' in r && r.conflict) setStale(true)
      return setMsg({ ok: false, text: r.error })
    }
    setStale(false)
    setMsg({ ok: true, text: decision === 'approve' ? 'Approved. The profile is updated.' : 'Declined. They will see your reason.' })
    router.refresh()
  }

  if (mode === 'review' && !corrections.length) return null

  return (
    <SectionCard id="corrections" title={mode === 'self' ? 'Corrections' : 'Requested corrections'}
      hint={mode === 'self' ? 'Ask your admin to fix a detail. Nothing changes until it is approved.' : undefined}
      action={mode === 'self' && !pending && !readOnly && !open ? <button className={btn.secondary} onClick={() => setOpen(true)}>Request a correction</button> : undefined}>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`mb-3 text-xs ${msg.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>{msg.text}</p>}

      {open && (
        <div className="mb-4 space-y-3 rounded-xl border border-border p-3">
          <PhoneField id="cr-phone" label="Phone" value={phone} onChange={setPhone} />
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Date of birth</span>
            <input type="date" className={inputCls} value={dob} onChange={e => setDob(e.target.value)} /></label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Emergency contact name</span>
            <input className={inputCls} value={eName} onChange={e => setEName(e.target.value)} /></label>
          <PhoneField id="cr-ephone" label="Emergency contact phone" value={ePhone} onChange={setEPhone} />
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Note for your admin (optional)</span>
            <textarea className={inputCls} rows={2} maxLength={300} value={note} onChange={e => setNote(e.target.value)} /></label>
          <div className="flex justify-end gap-2">
            <button className={btn.ghost} onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
            <button className={btn.primary} onClick={() => void send()} disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
          </div>
        </div>
      )}

      {corrections.length === 0 && !open && <p className="text-sm text-muted-foreground">No requests yet.</p>}
      <ul className="space-y-3">
        {corrections.map(c => (
          <li key={c.id} className="rounded-xl border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusPill tone={STATUS[c.status].tone}>{STATUS[c.status].label}</StatusPill>
              <span className="text-xs text-muted-foreground" suppressHydrationWarning>{c.submittedAt ? `Sent ${timeAgo(c.submittedAt)}` : ''}{c.reviewerCqid ? ` · reviewed by ${c.reviewerCqid}` : ''}</span>
            </div>
            <ul className="mt-2 space-y-1">
              {c.fields.map(f => (
                <li key={f.field} className="text-xs">
                  <span className="font-medium">{CORRECTION_LABEL[f.field]}:</span>{' '}
                  <span className="text-muted-foreground line-through">{show(f.field, f.from)}</span> → <span>{show(f.field, f.to)}</span>
                  {f.stale && mode === 'review' && <span className="ml-1 text-amber-700 dark:text-amber-300">(now {show(f.field, f.current)})</span>}
                </li>
              ))}
            </ul>
            {c.note && <p className="mt-2 text-xs text-muted-foreground">“{c.note}”</p>}
            {c.status === 'rejected' && c.reason && <p className="mt-2 text-xs">Reason: {c.reason}</p>}
            {c.status === 'pending' && mode === 'self' && !readOnly && (
              <button className={`${btn.ghost} mt-2 px-0 text-xs`} disabled={busy} onClick={() => void cancel(c.id)}>Cancel request</button>
            )}
            {c.status === 'pending' && mode === 'review' && !readOnly && (
              <div className="mt-3 space-y-2">
                {(stale || c.fields.some(f => f.stale)) && (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-xs">Some details changed after this request. Check the current values before applying.</p>
                )}
                <input className={inputCls} placeholder="Reason if you decline (they will see it)" value={reason} onChange={e => setReason(e.target.value)} maxLength={300} />
                <div className="flex flex-wrap justify-end gap-2">
                  <button className={btn.secondary} disabled={busy} onClick={() => void review(c.id, 'decline')}>Decline</button>
                  {(stale || c.fields.some(f => f.stale))
                    ? <button className={btn.primary} disabled={busy} onClick={() => void review(c.id, 'approve', true)}>Apply anyway</button>
                    : <button className={btn.primary} disabled={busy} onClick={() => void review(c.id, 'approve')}>{busy ? 'Working…' : 'Approve'}</button>}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  )
}
