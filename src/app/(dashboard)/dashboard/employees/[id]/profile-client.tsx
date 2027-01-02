'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, ChevronDown, ExternalLink, KeyRound, Pencil, ShieldAlert } from 'lucide-react'
import Header from '@/components/layout/header'
import AppSelect from '@/components/ui/app-select'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { OverflowMenu, type OverflowItem } from '@/components/ui/overflow-menu'
import { usePermissions } from '@/contexts/permission-context'
import { usePrivacy } from '@/contexts/privacy-context'
import { nameFor } from '@/lib/utils/employee-display'
import type { ProfileData } from '@/lib/employees/load'
import { KNOWN_SALARY_TYPES, SALARY_TYPE_LABEL, type Section } from '@/lib/employees/sections'
import { ACCESS_LABEL } from '@/lib/employees/status'
import {
  Facts, SectionCard, StatusPill, btn, dateLabel, expiryLabel, inputCls, tenureLabel, timeAgo,
} from '@/components/employees/bits'
import { ProfileHeader, nextStepText } from '@/components/employees/profile-summary'
import { PhoneField, phoneDraft, phoneFromDraft, type PhoneDraft } from '@/components/employees/phone-field'
import { CorrectionsSection } from '@/components/employees/corrections-section'
import { InviteLinkDialog } from '@/components/employees/invite-dialog'
import { Chip } from '@/components/employees/add-employee-sheet'
import { adminResetPassword } from '../../settings/employee-actions'
import {
  archiveEmployeeWithChecks, getAccessSummary, prepareInvite, previewDesignationChange,
  restoreEmployeeRecord, revokeInvite, saveAssignments, saveEmployeeSection,
  type AccessModule, type AccessSummary, type ArchiveStep,
} from '../actions'
import AgreementsSection from './agreements-section'
import { EmployeeCreditSection } from '@/components/employees/credit-panel'
import type { EmployeeCreditSummary } from '@/lib/finance/employee-credit'

type EditKey = 'contact' | 'personal' | 'work' | 'pay' | null

export default function ProfileClient({ p, initialEdit, agreements, clients, services, credit }: {
  p: ProfileData
  initialEdit: 'contact' | 'work' | 'personal' | null
  agreements: unknown[]
  clients: unknown[]
  services: unknown[]
  credit?: { summary: EmployeeCreditSummary | undefined; canAdd: boolean; gaveNotSetUp: boolean; error: string | null } | null
}) {
  const router = useRouter()
  usePermissions() // registers the viewer's visible names
  const [editing, setEditing] = useState<EditKey>(initialEdit)
  // A ref, so two section saves in a row each send the newest version.
  const version = useRef<string | null>(p.updatedAt)
  const [invite, setInvite] = useState<{ url: string; expiresAt: string } | null>(null)
  const [confirm, setConfirm] = useState<null | 'revoke' | 'reset' | 'restore'>(null)
  const [tempPassword, setTempPassword] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { version.current = p.updatedAt }, [p.updatedAt])
  useEffect(() => {
    if (initialEdit) document.getElementById(initialEdit === 'work' ? 'work' : initialEdit === 'personal' ? 'personal' : 'contact')?.scrollIntoView({ block: 'start' })
  }, [initialEdit])

  const shown = nameFor(p.cqid)
  const step = nextStepText(p)
  const c = p.caps

  /** Save one section; keeps the editor open with the entries on any failure. */
  const save = async (section: Section, patch: Record<string, unknown>): Promise<string | null> => {
    const r = await saveEmployeeSection(p.id, section, patch, version.current).catch(() => ({ ok: false as const, error: 'No answer from the server. Your changes are still here; try again.' }))
    if (!r.ok) return r.error
    version.current = r.data.updatedAt
    setEditing(null)
    setNotice({ ok: true, text: 'Saved.' })
    router.refresh()
    return null
  }

  const doInvite = async () => {
    setBusy(true); setNotice(null)
    const r = await prepareInvite(p.id).catch(() => ({ ok: false as const, error: 'Could not prepare the invitation. Try again.' }))
    setBusy(false)
    if (!r.ok) return setNotice({ ok: false, text: r.error })
    setInvite(r.data)
    router.refresh()
  }

  const runConfirm = async () => {
    const what = confirm
    setConfirm(null); setBusy(true); setNotice(null)
    try {
      if (what === 'revoke') {
        const r = await revokeInvite(p.id)
        setNotice(r.ok ? { ok: true, text: 'Invitation revoked. The link no longer works.' } : { ok: false, text: r.error })
      } else if (what === 'reset') {
        const r = await adminResetPassword(p.id)
        if (r.ok && r.data) setTempPassword(r.data.tempPassword)
        else setNotice({ ok: false, text: r.error ?? 'Could not reset the password.' })
      } else if (what === 'restore') {
        const r = await restoreEmployeeRecord(p.id)
        setNotice(r.ok ? { ok: true, text: `${p.cqid} is restored with the same CQID. Check their designation and assignments.` } : { ok: false, text: r.error })
      }
      router.refresh()
    } catch {
      setNotice({ ok: false, text: 'No answer from the server. Try again.' })
    } finally { setBusy(false) }
  }

  const menu: OverflowItem[] = []
  if (c.canInvite && !p.contact?.hasAccount && p.employment !== 'archived') {
    menu.push({ label: p.access === 'invite_pending' || p.access === 'invite_expired' ? 'Make a new invite link' : 'Prepare invite', onClick: () => void doInvite() })
    if (p.access === 'invite_pending' || p.access === 'invite_expired') menu.push({ label: 'Revoke invite', onClick: () => setConfirm('revoke') })
  }
  if (c.canInvite && p.contact?.hasAccount && p.employment !== 'archived') menu.push({ label: 'Issue temporary password', icon: KeyRound, onClick: () => setConfirm('reset') })
  menu.push({ label: 'Copy profile link', onClick: () => { void navigator.clipboard?.writeText(`${location.origin}/dashboard/employees/${p.id}`) } })
  if (c.canPreviewAccess) menu.push({ label: 'Open legacy editor in Settings', icon: ExternalLink, onClick: () => router.push('/dashboard/settings?tab=employees') })

  return (
    <>
      <Header title={shown} crumbLabel={shown} />
      <div className="mx-auto w-full max-w-6xl space-y-4 px-3 pb-12 pt-4 sm:px-6">
        {p.readOnly && <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">You are viewing as someone else. Everything here is read-only.</p>}

        <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
          <ProfileHeader p={p} actions={
            <>
              {c.canEdit && !p.readOnly && <button className={btn.secondary} onClick={() => setEditing('contact')}><Pencil className="h-4 w-4" aria-hidden /> Edit details</button>}
              {menu.length > 0 && <OverflowMenu label={`More for ${p.cqid}`} items={menu} />}
            </>
          } />
          {step && <p className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{step}</p>}
          {notice && <p role={notice.ok ? 'status' : 'alert'} className={`mt-3 text-xs ${notice.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>{notice.text}</p>}
          {p.partial.length > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Some parts could not be loaded ({p.partial.join(', ')}).</p>}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="space-y-4">
            <ContactSection p={p} editing={editing === 'contact'} onEdit={() => setEditing('contact')} onCancel={() => setEditing(null)} save={save} />
            {p.personal && <PersonalSection p={p} editing={editing === 'personal'} onEdit={() => setEditing('personal')} onCancel={() => setEditing(null)} save={save} />}
            <WorkSection p={p} editing={editing === 'work'} onEdit={() => setEditing('work')} onCancel={() => setEditing(null)} save={save} />
            {p.history && <HistorySection p={p} />}
          </div>
          <div className="space-y-4">
            {p.caps.isSelf && p.corrections && (
              <CorrectionsSection mode="self" corrections={p.corrections} readOnly={p.readOnly}
                current={{ phone: p.contact?.phone ?? null, dateOfBirth: p.personal?.dateOfBirth ?? null, emergencyName: p.personal?.emergencyName ?? null, emergencyPhone: p.personal?.emergencyPhone ?? null }} />
            )}
            {!p.caps.isSelf && p.caps.canReview && p.corrections && <CorrectionsSection mode="review" corrections={p.corrections} readOnly={p.readOnly} />}
            <AccountSection p={p} busy={busy} onInvite={() => void doInvite()} onRevoke={() => setConfirm('revoke')} onRestore={() => setConfirm('restore')} />
            {p.pay && <PaySection p={p} editing={editing === 'pay'} onEdit={() => setEditing('pay')} onCancel={() => setEditing(null)} save={save} />}
            {credit && (
              <SectionCard id="credit" title="Credit" hint="Money taken from the company and money given to it, and who owes whom.">
                <EmployeeCreditSection employeeId={p.id} cqid={p.cqid} summary={credit.summary}
                  canAdd={credit.canAdd && !p.readOnly} gaveNotSetUp={credit.gaveNotSetUp} error={credit.error} />
              </SectionCard>
            )}
          </div>
        </div>

        {c.canManageAgreements && (
          <SectionCard title="Commission agreements" hint="Special rates for this person. Changes apply to future earnings; settled months are not recalculated.">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            <AgreementsSection employeeId={p.id} agreements={agreements as any} clients={clients as any[]} services={services as any[]} />
          </SectionCard>
        )}
      </div>

      {invite && <InviteLinkDialog cqid={p.cqid} url={invite.url} expiresAt={invite.expiresAt} onClose={() => setInvite(null)} />}
      {confirm === 'revoke' && <ConfirmDialog title="Revoke the invitation?" body="The link stops working at once. You can make a new one later." confirmLabel="Revoke" danger onCancel={() => setConfirm(null)} onConfirm={() => void runConfirm()} />}
      {confirm === 'reset' && <ConfirmDialog title="Issue a temporary password?" body={`${p.cqid}'s current password stops working. You will see the temporary one once, and must pass it on yourself.`} confirmLabel="Issue password" danger onCancel={() => setConfirm(null)} onConfirm={() => void runConfirm()} />}
      {confirm === 'restore' && <ConfirmDialog title={`Restore ${p.cqid}?`} body="They come back as the same person with the same CQID and history. Sign-in is unblocked if they had an account; old invite, calendar and extension links stay revoked." confirmLabel="Restore" onCancel={() => setConfirm(null)} onConfirm={() => void runConfirm()} />}
      {tempPassword && (
        <ConfirmDialog title="Temporary password" body={`Give this to ${p.cqid} privately: ${tempPassword}  They will be offered to set their own after signing in. It is not shown again.`} confirmLabel="Done" onCancel={() => setTempPassword(null)} onConfirm={() => setTempPassword(null)} />
      )}
    </>
  )
}

type SectionProps = { p: ProfileData; editing: boolean; onEdit: () => void; onCancel: () => void; save: (s: Section, patch: Record<string, unknown>) => Promise<string | null> }

function EditButton({ onClick, label = 'Edit' }: { onClick: () => void; label?: string }) {
  return <button className={`${btn.ghost} px-2 py-1 text-xs`} onClick={onClick}><Pencil className="h-3.5 w-3.5" aria-hidden /> {label}</button>
}

function EditorFooter({ busy, dirty, onCancel, error }: { busy: boolean; dirty: boolean; onCancel: () => void; error: string | null }) {
  return (
    <div className="mt-3 space-y-2">
      {error && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btn.ghost} onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className={btn.primary} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

function useBusy() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<string | null>) => {
    if (busy) return
    setBusy(true); setError(null)
    try { setError(await fn()) } finally { setBusy(false) }
  }
  return { busy, error, setError, run }
}

function ContactSection({ p, editing, onEdit, onCancel, save }: SectionProps) {
  const canEdit = p.caps.canEdit && !p.readOnly
  const [phone, setPhone] = useState<PhoneDraft>(phoneDraft(p.contact?.phone))
  const [email, setEmail] = useState(p.contact?.email ?? '')
  const [joined, setJoined] = useState(p.joinedDate ?? '')
  const { busy, error, setError, run } = useBusy()
  // Fresh drafts each time editing opens (state adjusted during render, not in an effect).
  const [wasEditing, setWasEditing] = useState(editing)
  if (editing !== wasEditing) { setWasEditing(editing); if (editing) { setPhone(phoneDraft(p.contact?.phone)); setEmail(p.contact?.email ?? ''); setJoined(p.joinedDate ?? ''); setError(null) } }

  const phoneNow = phoneFromDraft(phone)
  const contactPatch: Record<string, unknown> = {}
  if (phoneNow.ok && (phoneNow.value ?? null) !== (p.contact?.phone ?? null)) contactPatch.phone = phoneNow.value
  if (!p.contact?.hasAccount && email.trim().toLowerCase() !== (p.contact?.email ?? '').toLowerCase()) contactPatch.email = email
  const joinedChanged = (joined || null) !== (p.joinedDate ?? null)
  const dirty = !phoneNow.ok || Object.keys(contactPatch).length > 0 || joinedChanged

  return (
    <SectionCard id="contact" title="Overview and contact" action={canEdit && !editing && p.contact ? <EditButton onClick={onEdit} /> : undefined}>
      {editing && p.contact ? (
        <form noValidate onSubmit={e => {
          e.preventDefault()
          void run(async () => {
            if (!phoneNow.ok) return phoneNow.error
            // Two sections, saved one after the other; each writes only its own columns.
            if (Object.keys(contactPatch).length) { const err = await save('contact', contactPatch); if (err) return err }
            if (joinedChanged) { const err = await save('work', { joined_date: joined || null }); if (err) return Object.keys(contactPatch).length ? `Contact saved. Joining date: ${err}` : err }
            return null
          })
        }} className="space-y-3">
          <PhoneField id="ed-phone" label="Phone" value={phone} onChange={setPhone} error={!phoneNow.ok ? phoneNow.error : null} />
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Email</span>
            <input className={inputCls} type="email" value={email} disabled={p.contact.hasAccount} onChange={e => setEmail(e.target.value)} />
            {p.contact.hasAccount && <span className="mt-1 block text-[11px] text-muted-foreground">This is their sign-in. A sign-in change needs verification and is not done from a profile form.</span>}
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Joining date</span>
            <input className={inputCls} type="date" value={joined} onChange={e => setJoined(e.target.value)} />
          </label>
          <EditorFooter busy={busy} dirty={dirty} onCancel={onCancel} error={error} />
        </form>
      ) : (
        <Facts rows={[
          ['Designation', p.designation?.name ?? null],
          ['Joined', p.joinedDate ? `${dateLabel(p.joinedDate)} · ${tenureLabel(p.joinedDate)}` : null],
          ...(p.contact ? [
            [p.contact.hasAccount ? 'Email (sign-in)' : 'Email', p.contact.email] as [string, React.ReactNode],
            ['Phone', p.contact.phone] as [string, React.ReactNode],
          ] : []),
        ]} />
      )}
    </SectionCard>
  )
}

function PersonalSection({ p, editing, onEdit, onCancel, save }: SectionProps) {
  const canEdit = p.caps.canEdit && !p.readOnly
  const cur = p.personal!
  const [dob, setDob] = useState(cur.dateOfBirth ?? '')
  const [eName, setEName] = useState(cur.emergencyName ?? '')
  const [ePhone, setEPhone] = useState<PhoneDraft>(phoneDraft(cur.emergencyPhone))
  const { busy, error, setError, run } = useBusy()
  // Fresh drafts each time editing opens (state adjusted during render, not in an effect).
  const [wasEditing, setWasEditing] = useState(editing)
  if (editing !== wasEditing) { setWasEditing(editing); if (editing) { setDob(cur.dateOfBirth ?? ''); setEName(cur.emergencyName ?? ''); setEPhone(phoneDraft(cur.emergencyPhone)); setError(null) } }
  const ep = phoneFromDraft(ePhone)
  const patch: Record<string, unknown> = {}
  if ((dob || null) !== (cur.dateOfBirth ?? null)) patch.date_of_birth = dob || null
  if ((eName.trim() || null) !== (cur.emergencyName ?? null)) patch.emergency_contact_name = eName.trim() || null
  if (ep.ok && (ep.value ?? null) !== (cur.emergencyPhone ?? null)) patch.emergency_contact_phone = ep.value

  return (
    <SectionCard id="personal" title="Personal and emergency" hint="Private. Shown only to the person and to those who manage staff records."
      action={canEdit && !editing ? <EditButton onClick={onEdit} /> : undefined}>
      {editing ? (
        <form noValidate className="space-y-3" onSubmit={e => { e.preventDefault(); void run(async () => (!ep.ok ? ep.error : save('personal', patch))) }}>
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Date of birth</span>
            <input className={inputCls} type="date" value={dob} onChange={e => setDob(e.target.value)} /></label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Emergency contact name</span>
            <input className={inputCls} value={eName} onChange={e => setEName(e.target.value)} /></label>
          <PhoneField id="ed-ephone" label="Emergency contact phone" value={ePhone} onChange={setEPhone} error={!ep.ok ? ep.error : null} />
          <EditorFooter busy={busy} dirty={!ep.ok || Object.keys(patch).length > 0} onCancel={onCancel} error={error} />
        </form>
      ) : (
        <Facts rows={[
          ['Date of birth', dateLabel(cur.dateOfBirth)],
          ['Emergency contact', cur.emergencyName],
          ['Emergency phone', cur.emergencyPhone],
        ]} />
      )}
    </SectionCard>
  )
}

function WorkSection({ p, editing, onEdit, onCancel }: SectionProps) {
  const router = useRouter()
  const canEdit = p.caps.canEdit && !p.readOnly && !!p.options?.catalog
  const catalog = p.options?.catalog
  const [cats, setCats] = useState<string[]>(p.assignments.categories.map(c => c.id))
  const [svcs, setSvcs] = useState<string[]>(p.assignments.direct.map(s => s.id))
  const { busy, error, setError, run } = useBusy()
  // Fresh drafts each time editing opens (state adjusted during render, not in an effect).
  const [wasEditing, setWasEditing] = useState(editing)
  if (editing !== wasEditing) { setWasEditing(editing); if (editing) { setCats(p.assignments.categories.map(c => c.id)); setSvcs(p.assignments.direct.map(s => s.id)); setError(null) } }

  // What would still be in scope after this edit, and why.
  const preview = useMemo(() => {
    if (!catalog) return null
    const catSet = new Set(cats), svcSet = new Set(svcs)
    const catName = new Map(catalog.categories.map(c => [c.id, c.name]))
    const stays = (sid: string) => svcSet.has(sid) || (() => { const s = catalog.services.find(x => x.id === sid); return !!s?.categoryId && catSet.has(s.categoryId) })()
    const removedDirect = p.assignments.direct.filter(s => !svcSet.has(s.id)).map(s => {
      const svc = catalog.services.find(x => x.id === s.id)
      const via = svc?.categoryId && catSet.has(svc.categoryId) ? catName.get(svc.categoryId) : null
      return { name: s.name, via }
    })
    const lostServices = p.assignments.effective.filter(s => !stays(s.id))
    const lostIds = new Set(lostServices.map(s => s.id))
    const affectedWork = (p.work?.items ?? []).filter(i => i.serviceId && lostIds.has(i.serviceId)).length
    return { removedDirect, lostServices, affectedWork }
  }, [cats, svcs, catalog, p.assignments, p.work])

  const catsChanged = cats.slice().sort().join() !== p.assignments.categories.map(c => c.id).sort().join()
  const svcsChanged = svcs.slice().sort().join() !== p.assignments.direct.map(s => s.id).sort().join()

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter(x => x !== id) : [...list, id])

  return (
    <SectionCard id="work" title="Work and responsibilities"
      hint="A department gives every service inside it. A direct service is assigned on its own."
      action={canEdit && !editing ? <EditButton onClick={onEdit} label="Change" /> : undefined}>
      {editing && catalog ? (
        <form noValidate onSubmit={e => {
          e.preventDefault()
          void run(async () => {
            // Only the lists that changed are sent: an untouched list is never rewritten.
            const r = await saveAssignments(p.id, { ...(catsChanged ? { categoryIds: cats } : {}), ...(svcsChanged ? { serviceIds: svcs } : {}) })
              .catch(() => ({ ok: false as const, error: 'No answer from the server. Try again; nothing is duplicated.' }))
            if (!r.ok) { router.refresh(); return r.error }
            onCancel(); router.refresh(); return null
          })
        }}>
          <fieldset>
            <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Departments</legend>
            <div className="flex flex-wrap gap-1.5">
              {catalog.categories.filter(c => c.isActive || cats.includes(c.id)).map(c => <Chip key={c.id} on={cats.includes(c.id)} onClick={() => toggle(cats, setCats, c.id)}>{c.name}</Chip>)}
            </div>
          </fieldset>
          <fieldset className="mt-3">
            <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Direct services</legend>
            <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">
              {catalog.services.filter(s => s.isActive || svcs.includes(s.id)).map(s => <Chip key={s.id} on={svcs.includes(s.id)} onClick={() => toggle(svcs, setSvcs, s.id)}>{s.name}</Chip>)}
            </div>
          </fieldset>
          {preview && (preview.removedDirect.length > 0 || preview.lostServices.length > 0) && (
            <div className="mt-3 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
              {preview.removedDirect.filter(r => r.via).map(r => <p key={r.name}>{r.name} stays: it is included through {r.via}.</p>)}
              {preview.lostServices.length > 0 && <p>They will no longer work on: {preview.lostServices.map(s => s.name).join(', ')}.</p>}
              {preview.affectedWork > 0 && <p className="font-medium">{preview.affectedWork} open item{preview.affectedWork > 1 ? 's' : ''} use{preview.affectedWork === 1 ? 's' : ''} these services and may need a new owner. Past work and contributions are kept.</p>}
            </div>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">This changes only {p.cqid}, not the department or the designation.</p>
          <EditorFooter busy={busy} dirty={catsChanged || svcsChanged} onCancel={onCancel} error={error} />
        </form>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap gap-1.5">
            {p.assignments.categories.map(c => <span key={c.id} className="rounded-md bg-primary/10 px-2 py-0.5 text-xs text-primary">{c.name}</span>)}
            {p.assignments.direct.map(s => <span key={s.id} className="rounded-md bg-muted px-2 py-0.5 text-xs">{s.name}</span>)}
            {!p.assignments.categories.length && !p.assignments.direct.length && <span className="text-xs text-muted-foreground">{p.isAdminDesignation ? 'Admins see every service.' : 'Nothing assigned, so they see only their own work.'}</span>}
          </div>
          {p.assignments.effective.length > 0 && (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden /> All {p.assignments.effective.length} services they work on
              </summary>
              <ul className="mt-2 space-y-0.5 text-xs">
                {p.assignments.effective.map(s => (
                  <li key={s.id}>
                    <span className="font-medium">{s.name}</span>{' '}
                    <span className="text-muted-foreground">
                      {s.direct && s.viaCategories.length ? `is assigned directly and through ${s.viaCategories.join(', ')}`
                        : s.direct ? 'is assigned directly' : `is included through ${s.viaCategories.join(', ')}`}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {p.work && (
            <div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <Stat label="Open tasks" value={p.work.openTasks} />
                <Stat label="Open requests" value={p.work.openRequests} />
                <Stat label="Overdue requests" value={p.work.overdue} warn={p.work.overdue > 0} />
              </div>
              {p.work.items.length > 0 && (
                <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
                  {p.work.items.map(i => (
                    <li key={`${i.kind}-${i.id}`} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                      <Link className="min-w-0 truncate hover:underline" href={i.kind === 'task' ? `/dashboard/tasks?task=${i.id}` : `/dashboard/requests?focus=${i.id}`}>
                        <span className="text-muted-foreground">{i.kind === 'task' ? 'Task' : 'Request'} · </span>{i.title}
                      </Link>
                      {i.due && <span className={`shrink-0 ${i.overdue ? 'text-rose-700 dark:text-rose-300' : 'text-muted-foreground'}`}>{i.overdue ? 'Overdue · ' : 'Due '}{dateLabel(i.due)}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </SectionCard>
  )
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className={`rounded-lg border p-2 ${warn ? 'border-amber-500/30 bg-amber-500/5' : 'border-border'}`}>
      <div className="text-base font-semibold tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  )
}

const ACCESS_EXPLAIN: Record<ProfileData['access'], string> = {
  no_login: 'No app login. Fine for people who do not use Cirqle.',
  invite_pending: 'An invitation link is waiting to be used.',
  invite_expired: 'The invitation expired before it was used.',
  registered: 'Has an account and can sign in.',
  disabled: 'Has an account, but sign-in is blocked because they are archived.',
  needs_attention: 'The stored account state does not add up.',
}

function AccountSection({ p, busy, onInvite, onRevoke, onRestore }: { p: ProfileData; busy: boolean; onInvite: () => void; onRevoke: () => void; onRestore: () => void }) {
  const router = useRouter()
  const c = p.caps
  const ro = p.readOnly
  const [access, setAccess] = useState<{ loading: boolean; data?: AccessSummary; error?: string } | null>(null)
  const [dsg, setDsg] = useState<string>(p.designation?.id ?? '')
  const [dsgPreview, setDsgPreview] = useState<{ loading: boolean; gained?: AccessModule[]; lost?: AccessModule[]; error?: string } | null>(null)
  const [dsgBusy, setDsgBusy] = useState(false)
  const [archiveAsk, setArchiveAsk] = useState(false)
  const [steps, setSteps] = useState<{ list: ArchiveStep[]; complete: boolean } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [version, setVersion] = useState(p.updatedAt)
  const [seenUpdatedAt, setSeenUpdatedAt] = useState(p.updatedAt)
  if (p.updatedAt !== seenUpdatedAt) { setSeenUpdatedAt(p.updatedAt); setVersion(p.updatedAt) }

  const loadAccess = async () => {
    setAccess({ loading: true })
    const r = await getAccessSummary(p.id).catch(() => ({ ok: false as const, error: 'Could not load access.' }))
    setAccess(r.ok ? { loading: false, data: r.data } : { loading: false, error: r.error })
  }
  const previewDsg = async (id: string) => {
    setDsg(id)
    if (id === (p.designation?.id ?? '')) { setDsgPreview(null); return }
    setDsgPreview({ loading: true })
    const r = await previewDesignationChange(p.id, id || null).catch(() => ({ ok: false as const, error: 'Could not preview.' }))
    setDsgPreview(r.ok ? { loading: false, gained: r.data.gained, lost: r.data.lost } : { loading: false, error: r.error })
  }
  const applyDsg = async () => {
    setDsgBusy(true); setMsg(null)
    const r = await saveEmployeeSection(p.id, 'role', { designation_id: dsg || null }, version).catch(() => ({ ok: false as const, error: 'No answer from the server. Try again.' }))
    setDsgBusy(false)
    if (!r.ok) return setMsg(r.error)
    setVersion(r.data.updatedAt); setDsgPreview(null); setAccess(null)
    router.refresh()
  }
  const archive = async () => {
    setArchiveAsk(false); setMsg(null)
    const r = await archiveEmployeeWithChecks(p.id).catch(() => ({ ok: false as const, error: 'No answer from the server. Try again; it is safe to repeat.' }))
    if (!r.ok) return setMsg(r.error)
    setSteps({ list: r.data.steps, complete: r.data.complete })
    router.refresh()
  }

  const openWork = p.work ? p.work.openTasks + p.work.openRequests : null

  return (
    <SectionCard id="account" title="Account and access">
      <div className="space-y-2 text-sm">
        <div className="flex items-center gap-2"><StatusPill tone={p.access === 'registered' ? 'good' : p.access === 'needs_attention' ? 'bad' : p.access === 'invite_expired' ? 'warn' : 'neutral'}>{ACCESS_LABEL[p.access]}</StatusPill></div>
        <p className="text-xs text-muted-foreground">{ACCESS_EXPLAIN[p.access]}</p>
        {p.warnings.map(w => <p key={w} className="text-xs text-rose-700 dark:text-rose-300">{w}</p>)}
        {p.inviteExpiresAt && <p className="text-xs">{expiryLabel(p.inviteExpiresAt)}</p>}
        {p.registeredAt && <p className="text-xs text-muted-foreground">Registered {dateLabel(p.registeredAt.slice(0, 10))}</p>}
        {p.archivedAt && <p className="text-xs text-muted-foreground">Archived {dateLabel(p.archivedAt.slice(0, 10))}</p>}
        {msg && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{msg}</p>}

        {!ro && c.canInvite && p.employment !== 'archived' && !p.contact?.hasAccount && (
          <div className="flex flex-wrap gap-2 pt-1">
            <button className={btn.secondary} disabled={busy} onClick={onInvite}>{p.access === 'invite_pending' || p.access === 'invite_expired' ? 'Make a new link' : 'Prepare invite'}</button>
            {(p.access === 'invite_pending' || p.access === 'invite_expired') && <button className={btn.ghost} disabled={busy} onClick={onRevoke}>Revoke</button>}
          </div>
        )}
      </div>

      {c.canPreviewAccess && (
        <div className="mt-4 border-t border-border pt-3">
          {!access ? (
            <button className={`${btn.ghost} px-0 text-xs text-primary`} onClick={() => void loadAccess()}>What can this person access?</button>
          ) : access.loading ? <p className="text-xs text-muted-foreground">Loading access…</p>
            : access.error ? <p className="text-xs text-rose-700 dark:text-rose-300">{access.error}</p>
            : access.data && <AccessList s={access.data} />}
        </div>
      )}

      {!ro && c.canAssignDesignation && p.options?.designations && (
        <div className="mt-4 border-t border-border pt-3">
          <label className="block text-xs font-medium text-muted-foreground">
            Designation for {p.cqid}
            <AppSelect value={dsg} onChange={e => void previewDsg(e.target.value)} wrapperClassName="mt-1">
              <option value="">No designation</option>
              {p.options.designations.map(d => <option key={d.id} value={d.id}>{d.name}{d.isAdmin ? ' (admin)' : ''}</option>)}
            </AppSelect>
          </label>
          <p className="mt-1 text-[11px] text-muted-foreground">Changes only this person. To change what a designation allows for everyone, use <Link className="underline" href="/dashboard/settings/designations">Designations</Link>.</p>
          {dsgPreview?.loading && <p className="mt-2 text-xs text-muted-foreground">Checking what changes…</p>}
          {dsgPreview?.error && <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">{dsgPreview.error}</p>}
          {dsgPreview?.gained && dsgPreview.lost && (
            <div className="mt-2 space-y-2 text-xs">
              <AccessDiff title="Gains" mods={dsgPreview.gained} tone="gain" />
              <AccessDiff title="Loses" mods={dsgPreview.lost} tone="lose" />
              <div className="flex justify-end gap-2">
                <button className={btn.ghost} onClick={() => { setDsg(p.designation?.id ?? ''); setDsgPreview(null) }}>Cancel</button>
                <button className={btn.primary} disabled={dsgBusy} onClick={() => void applyDsg()}>{dsgBusy ? 'Saving…' : 'Change designation'}</button>
              </div>
            </div>
          )}
        </div>
      )}

      {!ro && c.canArchive && (
        <div className="mt-4 border-t border-border pt-3">
          {steps && (
            <div className="mb-3 space-y-1 text-xs" role="status">
              {steps.list.map(s => <p key={s.step} className={s.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}>{s.ok ? '✓' : '✗'} {s.step}{s.note ? `: ${s.note}` : ''}</p>)}
              {!steps.complete && <button className={btn.secondary} onClick={() => void archive()}>Retry the failed steps</button>}
            </div>
          )}
          {p.employment === 'archived'
            ? <button className={btn.secondary} onClick={onRestore}>Restore {p.cqid}</button>
            : <button className={btn.danger} onClick={() => setArchiveAsk(true)}><ShieldAlert className="h-4 w-4" aria-hidden /> Archive and close access</button>}
        </div>
      )}

      {archiveAsk && (
        <ConfirmDialog
          title={`Archive ${p.cqid}?`}
          body={`${openWork === null ? 'Check their open work in Tasks first.' : openWork > 0 ? `${openWork} open task${openWork > 1 ? 's or requests stay' : ' or request stays'} assigned to them; reassign in Tasks.` : 'They have no open work.'} Sign-in, unused invitations, the calendar feed and extension keys are closed. History, authorship, pay and commissions stay as they are. You can restore them later with the same CQID.`}
          confirmLabel="Archive"
          danger
          requireTypedText={p.cqid}
          onCancel={() => setArchiveAsk(false)}
          onConfirm={() => void archive()}
        />
      )}
    </SectionCard>
  )
}

export function AccessList({ s }: { s: AccessSummary }) {
  return (
    <div className="space-y-2 text-xs">
      <p><span className="font-medium">{s.designationName ?? 'No designation'}</span>{s.isAdmin ? ' · admin, so everything' : ''} · {s.total} of {s.catalogSize} permissions · {s.serviceScope === 'all' ? 'sees every service' : 'sees only assigned services'}</p>
      {s.total === 0 && <p className="text-muted-foreground">No permissions. Give them a designation.</p>}
      <ul className="space-y-1">
        {s.modules.map(m => (
          <li key={m.module}>
            <details>
              <summary className="cursor-pointer">
                <span className="capitalize">{m.module.replace(/_/g, ' ')}</span>
                <span className="text-muted-foreground"> · {m.granted.length}</span>
                {m.granted.some(g => g.critical) && <span className="ml-1 rounded bg-rose-500/10 px-1 text-[10px] text-rose-700 dark:text-rose-300">sensitive</span>}
              </summary>
              <ul className="ml-4 mt-1 list-disc text-muted-foreground">
                {m.granted.map(g => <li key={g.key}>{g.label}{g.critical ? ' (sensitive)' : ''}</li>)}
              </ul>
            </details>
          </li>
        ))}
      </ul>
      <details>
        <summary className="cursor-pointer text-muted-foreground">Raw permission keys</summary>
        <p className="mt-1 break-words font-mono text-[10px] text-muted-foreground">{s.modules.flatMap(m => m.granted.map(g => g.key)).join(', ')}</p>
      </details>
      <p className="text-muted-foreground">Why: these come from the designation. Departments and services decide which clients and work they see.</p>
    </div>
  )
}

function AccessDiff({ title, mods, tone }: { title: string; mods: AccessModule[]; tone: 'gain' | 'lose' }) {
  const n = mods.reduce((a, m) => a + m.granted.length, 0)
  return (
    <div className={`rounded-lg border p-2 ${tone === 'gain' ? 'border-emerald-500/30' : 'border-rose-500/30'}`}>
      <p className="font-medium">{title} {n} permission{n === 1 ? '' : 's'}</p>
      {n > 0 && (
        <ul className="mt-1 space-y-0.5 text-muted-foreground">
          {mods.map(m => <li key={m.module}><span className="capitalize">{m.module.replace(/_/g, ' ')}</span>: {m.granted.map(g => g.critical ? `${g.label} (sensitive)` : g.label).join(', ')}</li>)}
        </ul>
      )}
    </div>
  )
}

function PaySection({ p, editing, onEdit, onCancel, save }: SectionProps) {
  const pay = p.pay!
  const { figuresHidden } = usePrivacy()
  const { can } = usePermissions()
  const [reveal, setReveal] = useState(false)
  const [type, setType] = useState(pay.salaryType ?? '')
  const [base, setBase] = useState(pay.baseSalary == null ? '' : String(pay.baseSalary))
  const [hourly, setHourly] = useState(pay.hourlyRate == null ? '' : String(pay.hourlyRate))
  const [day, setDay] = useState(pay.salaryDay == null ? '' : String(pay.salaryDay))
  const { busy, error, setError, run } = useBusy()
  // Fresh drafts each time editing opens (state adjusted during render, not in an effect).
  const [wasEditing, setWasEditing] = useState(editing)
  if (editing !== wasEditing) { setWasEditing(editing); if (editing) { setType(pay.salaryType ?? ''); setBase(pay.baseSalary == null ? '' : String(pay.baseSalary)); setHourly(pay.hourlyRate == null ? '' : String(pay.hourlyRate)); setDay(pay.salaryDay == null ? '' : String(pay.salaryDay)); setError(null) } }

  const masked = figuresHidden || !reveal
  const money = (n: number | null) => n == null ? null : masked ? '••••' : `₹${n.toLocaleString('en-IN')}`
  const typeLabel = pay.salaryType ? SALARY_TYPE_LABEL[pay.salaryType] ?? `${pay.salaryType} (older type, kept as is)` : null
  const canEdit = p.caps.canEditPay && !p.readOnly

  const patch: Record<string, unknown> = {}
  if (type && type !== (pay.salaryType ?? '')) patch.salary_type = type
  if ((base === '' ? null : Number(base)) !== pay.baseSalary) patch.base_salary = base === '' ? null : Number(base)
  if ((hourly === '' ? null : Number(hourly)) !== pay.hourlyRate) patch.hourly_rate = hourly === '' ? null : Number(hourly)
  if (pay.salaryDaySupported && day && Number(day) !== pay.salaryDay) patch.salary_day = Number(day)

  return (
    <SectionCard id="pay" title="Pay"
      action={!editing ? (
        <span className="flex items-center gap-1">
          {!figuresHidden && <button className={`${btn.ghost} px-2 py-1 text-xs`} onClick={() => setReveal(r => !r)}>{reveal ? 'Hide' : 'Show'}</button>}
          {canEdit && <EditButton onClick={onEdit} />}
        </span>
      ) : undefined}>
      {editing ? (
        <form noValidate className="space-y-3" onSubmit={e => { e.preventDefault(); void run(() => save('pay', patch)) }}>
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Arrangement</span>
            <AppSelect value={type} onChange={e => setType(e.target.value)}>
              {!type && <option value="">Choose</option>}
              {KNOWN_SALARY_TYPES.map(t => <option key={t} value={t}>{SALARY_TYPE_LABEL[t]}</option>)}
              {pay.salaryType && !(KNOWN_SALARY_TYPES as readonly string[]).includes(pay.salaryType) && <option value={pay.salaryType}>{pay.salaryType} (older type, keep as is)</option>}
            </AppSelect></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Base salary (₹)</span>
              <input className={inputCls} type="number" min="0" step="0.01" value={base} onChange={e => setBase(e.target.value)} /></label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Hourly rate (₹)</span>
              <input className={inputCls} type="number" min="0" step="0.01" value={hourly} onChange={e => setHourly(e.target.value)} /></label>
          </div>
          <label className="block"><span className="mb-1 block text-xs font-medium text-muted-foreground">Pay day</span>
            <input className={inputCls} type="number" min="1" max="31" value={day} disabled={!pay.salaryDaySupported} onChange={e => setDay(e.target.value)} placeholder={pay.salaryDaySupported ? '1 to 31' : 'Not available yet'} />
            {!pay.salaryDaySupported && <span className="mt-1 block text-[11px] text-muted-foreground">Pay day needs a database update first. Until then everyone is paid on the 1st.</span>}
          </label>
          <p className="text-[11px] text-muted-foreground">Applies to future payroll only. Closed months, paid earnings and commission history are not recalculated.</p>
          <EditorFooter busy={busy} dirty={Object.keys(patch).length > 0} onCancel={onCancel} error={error} />
        </form>
      ) : (
        <>
          <Facts rows={[
            ['Arrangement', typeLabel],
            ['Base salary', money(pay.baseSalary)],
            ...(pay.hourlyRate ? [['Hourly rate', money(pay.hourlyRate)] as [string, React.ReactNode]] : []),
            ['Pay day', pay.salaryDaySupported ? (pay.salaryDay ? `${pay.salaryDay} of each month` : '1st (default)') : '1st (pay day not set up yet)'],
          ]} />
          {can('payroll.view') && <Link href="/dashboard/payroll" className={`${btn.ghost} mt-2 px-0 text-xs text-primary`}>Open payroll and payslips</Link>}
        </>
      )}
    </SectionCard>
  )
}

function HistorySection({ p }: { p: ProfileData }) {
  const items = p.history ?? []
  return (
    <SectionCard title="History" hint="What changed and who changed it. Values are not stored here.">
      {items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing recorded yet.</p> : (
        <ol className="space-y-2">
          {items.map(h => (
            <li key={h.id} className="flex items-baseline justify-between gap-3 text-sm">
              <span>{h.label}{h.actorCqid ? <span className="text-muted-foreground"> · by {nameFor(h.actorCqid)}</span> : null}</span>
              <time className="shrink-0 text-xs text-muted-foreground" dateTime={h.at} suppressHydrationWarning>{timeAgo(h.at)}</time>
            </li>
          ))}
        </ol>
      )}
    </SectionCard>
  )
}
