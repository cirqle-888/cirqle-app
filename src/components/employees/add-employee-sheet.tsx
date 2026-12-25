'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Check, Copy, X } from 'lucide-react'
import AppSelect from '@/components/ui/app-select'
import { useDialogFocus } from '@/lib/hooks/use-dialog-focus'
import { useBackClose } from '@/lib/mobile/back-stack'
import type { DirectoryCaps } from '@/lib/employees/viewer'
import { PHONE_COUNTRIES } from '@/lib/employees/phone'
import { createEmployeeRecord, findPossibleDuplicates, type NewEmployeeResult } from '@/app/(dashboard)/dashboard/employees/actions'
import { btn, expiryLabel, inputCls } from './bits'

type Opt = { id: string; name: string }

/**
 * Add a person once. Only name and email are required (the current schema's
 * minimum). Designation needs an admin; departments and services need edit
 * rights; pay and personal details are added later in their own sections.
 * The form carries one id from open to close, so a retry after a slow or
 * failed save returns the same person instead of creating a second one.
 */
export function AddEmployeeSheet({ caps, designations, categories, services, onClose, onCreated }: {
  caps: DirectoryCaps
  designations: Opt[]
  categories: Opt[]
  services: Opt[]
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const clientId = useMemo(() => crypto.randomUUID(), [])
  const [f, setF] = useState({ name: '', email: '', phoneCountry: 'IN', phone: '', joinedDate: '', designationId: '' })
  const [cats, setCats] = useState<string[]>([])
  const [svcs, setSvcs] = useState<string[]>([])
  const [busy, setBusy] = useState<null | 'save' | 'invite'>(null)
  const [error, setError] = useState<{ text: string; field?: string } | null>(null)
  const [dups, setDups] = useState<{ id: string; cqid: string; archived: boolean; match: string }[]>([])
  const [done, setDone] = useState<NewEmployeeResult | null>(null)
  const [copied, setCopied] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useDialogFocus(panel, { isConfirmation: false })
  const dirty = !!(f.name || f.email || f.phone)
  const tryClose = () => { if (!busy) onClose() }
  useBackClose(true, tryClose)

  const checkDups = async () => {
    if (!caps.canSeeContacts) return
    const r = await findPossibleDuplicates(f.email, f.phone ? `+${PHONE_COUNTRIES.find(c => c.code === f.phoneCountry)?.dial ?? ''}${f.phone}` : '').catch(() => null)
    if (r?.ok) setDups(r.data)
  }

  const submit = async (prepareInvite: boolean) => {
    if (busy) return   // one request at a time on a slow connection
    setError(null)
    if (!f.name.trim()) return setError({ text: 'Enter the person’s name.', field: 'name' })
    if (!f.email.trim()) return setError({ text: 'Enter an email. It becomes their sign-in if you invite them.', field: 'email' })
    setBusy(prepareInvite ? 'invite' : 'save')
    try {
      const r = await createEmployeeRecord({
        clientId, name: f.name, email: f.email, phoneCountry: f.phoneCountry, phone: f.phone,
        joinedDate: f.joinedDate || null, designationId: f.designationId || null,
        categoryIds: cats, serviceIds: svcs, prepareInvite,
      })
      if (!r.ok) { setError({ text: r.error, field: r.field }); return }
      setDone(r.data)
    } catch {
      setError({ text: 'No answer from the server. Your entries are kept; try again. Trying again will not add the person twice.' })
    } finally { setBusy(null) }
  }

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter(x => x !== id) : [...list, id])

  return (
    <div className="fixed inset-0 z-[90] flex justify-end bg-black/30 backdrop-blur-[1px]" onMouseDown={e => { if (e.target === e.currentTarget && !dirty) tryClose() }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="add-emp-title" tabIndex={-1}
        className="flex h-full w-full max-w-lg flex-col bg-background shadow-2xl focus:outline-none">
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 id="add-emp-title" className="text-sm font-semibold">{done ? 'Employee added' : 'Add employee'}</h2>
          <button type="button" onClick={tryClose} className={`${btn.ghost} p-1.5`} aria-label="Close"><X className="h-4 w-4" aria-hidden /></button>
        </div>

        {done ? (
          <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
            <p><span className="font-mono font-semibold">{done.cqid}</span> {done.reused ? 'was already saved from your earlier try.' : 'is saved.'}</p>
            {done.assignments !== 'none' && done.assignments !== 'saved' && (
              <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">Departments and services did not save: {done.assignments} Set them on the profile.</p>
            )}
            {done.invite && 'url' in done.invite && (
              <div className="rounded-xl border border-border p-3">
                <p className="text-xs text-muted-foreground">{expiryLabel(done.invite.expiresAt)}. Share it yourself; Cirqle does not send it.</p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{done.invite.url}</code>
                  <button className={btn.primary} onClick={() => { void navigator.clipboard?.writeText((done.invite as { url: string }).url).then(() => setCopied(true)) }}>
                    {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
              </div>
            )}
            {done.invite && 'error' in done.invite && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">The invitation was not prepared: {done.invite.error}</p>}
            <div className="flex gap-2">
              <button className={btn.primary} onClick={() => onCreated(done.id)}>Show in list</button>
              <Link className={btn.secondary} href={`/dashboard/employees/${done.id}`}>Open profile</Link>
            </div>
          </div>
        ) : (
          <form className="flex-1 space-y-4 overflow-y-auto p-5" onSubmit={e => { e.preventDefault(); void submit(false) }} noValidate>
            {error && <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error.text}</p>}
            <Field label="Full name" hint="Kept private. Colleagues see the CQID unless an admin shares the name.">
              <input className={inputCls} value={f.name} autoFocus aria-invalid={error?.field === 'name'} onChange={e => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="Email" hint="Used for their invitation and, once they register, their sign-in.">
              <input className={inputCls} type="email" value={f.email} aria-invalid={error?.field === 'email'} onBlur={() => void checkDups()} onChange={e => setF({ ...f, email: e.target.value })} />
            </Field>
            <Field label="Phone (optional)">
              <div className="flex gap-2">
                <AppSelect value={f.phoneCountry} onChange={e => setF({ ...f, phoneCountry: e.target.value })} wrapperClassName="w-40 shrink-0" aria-label="Country code">
                  {PHONE_COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
                </AppSelect>
                <input className={inputCls} inputMode="tel" value={f.phone} aria-invalid={error?.field === 'phone'} onBlur={() => void checkDups()} onChange={e => setF({ ...f, phone: e.target.value })} />
              </div>
            </Field>
            {dups.length > 0 && (
              <div role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
                <p className="font-medium">This may be someone already here:</p>
                <ul className="mt-1 space-y-0.5">
                  {dups.map(d => <li key={d.id}><Link className="underline" href={`/dashboard/employees/${d.id}`} target="_blank">{d.cqid}</Link> · same {d.match}{d.archived ? ' · archived (restore instead of adding again)' : ''}</li>)}
                </ul>
              </div>
            )}
            <Field label="Joining date (optional)">
              <input className={inputCls} type="date" value={f.joinedDate} onChange={e => setF({ ...f, joinedDate: e.target.value })} />
            </Field>
            {caps.canAssignDesignation && (
              <Field label="Designation (optional)" hint="Decides what they can see. You can preview access on their profile.">
                <AppSelect value={f.designationId} onChange={e => setF({ ...f, designationId: e.target.value })}>
                  <option value="">Choose later</option>
                  {designations.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </AppSelect>
              </Field>
            )}
            {caps.canEdit && categories.length > 0 && (
              <fieldset>
                <legend className="mb-1 text-xs font-medium text-muted-foreground">Department (optional)</legend>
                <div className="flex flex-wrap gap-1.5">
                  {categories.map(c => <Chip key={c.id} on={cats.includes(c.id)} onClick={() => toggle(cats, setCats, c.id)}>{c.name}</Chip>)}
                </div>
              </fieldset>
            )}
            {caps.canEdit && services.length > 0 && (
              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Direct services (optional){svcs.length ? ` · ${svcs.length}` : ''}</summary>
                <div className="mt-2 flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
                  {services.map(s => <Chip key={s.id} on={svcs.includes(s.id)} onClick={() => toggle(svcs, setSvcs, s.id)}>{s.name}</Chip>)}
                </div>
              </details>
            )}
            <p className="text-xs text-muted-foreground">Pay, birthday and emergency contact are added later on the profile, by the people allowed to.</p>
            <div className="sticky bottom-0 -mx-5 flex flex-wrap justify-end gap-2 border-t border-border bg-background px-5 py-3">
              <button type="button" className={btn.ghost} onClick={tryClose} disabled={!!busy}>Cancel</button>
              <button type="submit" className={caps.canInvite ? btn.secondary : btn.primary} disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save employee'}</button>
              {caps.canInvite && <button type="button" className={btn.primary} disabled={!!busy} onClick={() => void submit(true)}>{busy === 'invite' ? 'Saving…' : 'Save and prepare invite'}</button>}
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  )
}

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`}>
      {children}
    </button>
  )
}
