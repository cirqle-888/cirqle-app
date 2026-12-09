'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Building2, Check, EyeOff, Loader2, Plus, ShieldCheck, User, X } from 'lucide-react'
import Header from '@/components/layout/header'
import { usePermissions } from '@/contexts/permission-context'
import { displayEmployee } from '@/lib/utils/employee-display'
import { effectiveRule, type ChatAccessContext, type ChatAccessMode, type ChatAccessRule } from '@/lib/chat/access'
import type { ReceiptRule } from '@/lib/chat/receipts-hidden'
import { saveChatAccessRule, removeChatAccessRule, setReceiptRule, type ChatAccessSettings } from '../../chat/actions-plus'
import Select from '@/components/ui/select'

/**
 * Chat access, made simple: one card per department with a few plain
 * choices, people only where they differ from their department, and one
 * switch per card for hiding the office's "Seen" marks.
 */

type Subject = { type: 'department' | 'employee'; id: string }

/** The choices, in plain words. '' = no rule (default / follow department). */
const CHOICES: { mode: ChatAccessMode | ''; label: string; help: string }[] = [
  { mode: '', label: 'Default', help: 'Chats with the people they share work with.' },
  { mode: 'everyone', label: 'Everyone', help: 'Can chat with anyone in the company.' },
  { mode: 'own_department', label: 'Own team', help: 'Only with people in the same department (and admins).' },
  { mode: 'custom', label: 'Own team +', help: 'Own department plus the departments and people ticked below.' },
  { mode: 'none', label: 'No direct chats', help: 'No direct chats. Channels they are in still work.' },
]

export default function ChatAccessClient({ settings, error }: { settings: ChatAccessSettings | null; error: string | null }) {
  const { revealNames } = usePermissions()
  const [rules, setRules] = useState<ChatAccessRule[]>(settings?.rules ?? [])
  const [receipts, setReceipts] = useState<ReceiptRule[]>(settings?.receiptRules ?? [])
  const [saving, setSaving] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [added, setAdded] = useState<string[]>([])

  const departments = useMemo(() => settings?.departments ?? [], [settings])
  const employees = useMemo(() => settings?.employees ?? [], [settings])
  const officeSide = useMemo(() => new Set(settings?.officeSideIds ?? []), [settings])
  const label = (e: { name: string; cqid: string }) => displayEmployee(e, { revealNames, canReveal: true })
  const deptName = (id: string) => departments.find(d => d.id === id)?.name ?? 'Department'

  const ctx: ChatAccessContext = useMemo(() => ({
    rules,
    departmentsByEmployee: new Map(employees.map(e => [e.id, new Set(e.departmentIds)])),
    adminIds: new Set(employees.filter(e => e.isAdmin).map(e => e.id)),
    defaultVisible: () => null,
  }), [rules, employees])

  const ruleFor = (s: Subject) => rules.find(r => r.subjectType === s.type && r.subjectId === s.id) ?? null
  const hidesSeen = (s: Subject) => receipts.some(r => r.subjectType === s.type && r.subjectId === s.id)
  const done = (ok: boolean, text = 'Saved') => setMessage({ ok, text })

  async function saveMode(s: Subject, patch: Partial<Pick<ChatAccessRule, 'mode' | 'departmentIds' | 'employeeIds'>> | null) {
    const key = `${s.type}:${s.id}`
    const before = rules
    setSaving(key); setMessage(null)
    try {
      if (patch === null) {
        setRules(rules.filter(r => !(r.subjectType === s.type && r.subjectId === s.id)))
        const res = await removeChatAccessRule(s.type, s.id)
        if (!res.ok) { setRules(before); done(false, res.error) } else done(true)
      } else {
        const current = ruleFor(s)
        const next: ChatAccessRule = {
          subjectType: s.type, subjectId: s.id,
          mode: patch.mode ?? current?.mode ?? 'own_department',
          departmentIds: patch.departmentIds ?? current?.departmentIds ?? [],
          employeeIds: patch.employeeIds ?? current?.employeeIds ?? [],
        }
        setRules([...rules.filter(r => !(r.subjectType === s.type && r.subjectId === s.id)), next])
        const res = await saveChatAccessRule(next)
        if (!res.ok) { setRules(before); done(false, res.error) } else done(true)
      }
    } catch { setRules(before); done(false, 'Could not save. Try again.') }
    finally { setSaving(null) }
  }

  async function toggleSeen(s: Subject) {
    const on = !hidesSeen(s)
    const before = receipts
    setSaving(`seen:${s.type}:${s.id}`); setMessage(null)
    setReceipts(on ? [...receipts, { subjectType: s.type, subjectId: s.id }] : receipts.filter(r => !(r.subjectType === s.type && r.subjectId === s.id)))
    try {
      const res = await setReceiptRule(s.type, s.id, on)
      if (!res.ok) { setReceipts(before); done(false, res.error) } else done(true)
    } catch { setReceipts(before); done(false, 'Could not save. Try again.') }
    finally { setSaving(null) }
  }

  if (!settings) {
    return (
      <div className="space-y-5">
        <Header title="Chat Access" subtitle="Who can chat with whom" crumbLabel="Chat Access" />
        <p className="px-4 text-sm text-red-500 sm:px-6">{error ?? 'Could not load chat access.'}</p>
      </div>
    )
  }

  const officeLabel = employees.filter(e => officeSide.has(e.id)).map(label).join(', ') || 'admins'

  /** One card: a department, or a person who differs from their department. */
  const card = ({ subject, title, sub, icon: Icon, defaultHelp, onRemove }: {
    subject: Subject; title: string; sub: string; icon: typeof User; defaultHelp: string; onRemove?: () => void
  }) => {
    const rule = ruleFor(subject)
    const mode = rule?.mode ?? ''
    const key = `${subject.type}:${subject.id}`
    const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
    const choice = CHOICES.find(c => c.mode === mode)!
    const seen = hidesSeen(subject)
    const chip = (on: boolean, text: string, onClick: () => void, k: string) => (
      <button key={k} type="button" onClick={onClick}
        className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs ${on ? 'border-violet-500/60 bg-violet-500/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>
        {on && <Check className="h-3 w-3" />}{text}
      </button>
    )
    return (
      <div key={key} className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted"><Icon className="h-4 w-4 text-muted-foreground" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{title}</p>
            <p className="truncate text-xs text-muted-foreground">{sub}</p>
          </div>
          {(saving === key || saving === `seen:${key}`) && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          {onRemove && (
            <button type="button" onClick={onRemove} aria-label={`Remove ${title}`} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button>
          )}
        </div>

        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">Can chat with</p>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={`Who ${title} can chat with`}>
            {CHOICES.map(c => (
              <button key={c.mode || 'default'} type="button" role="radio" aria-checked={mode === c.mode}
                onClick={() => { if (c.mode !== mode) void saveMode(subject, c.mode === '' ? null : { mode: c.mode }) }}
                className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${mode === c.mode ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>
                {c.mode === '' && subject.type === 'employee' ? 'Same as department' : c.label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">{mode === '' ? defaultHelp : choice.help}</p>
        </div>

        {rule?.mode === 'custom' && (
          <div className="space-y-2 rounded-xl bg-muted/40 p-3">
            <p className="text-xs font-medium text-muted-foreground">Also these departments</p>
            <div className="flex flex-wrap gap-1.5">
              {departments.filter(d => !(subject.type === 'department' && d.id === subject.id)).map(d =>
                chip(rule.departmentIds.includes(d.id), d.name, () => void saveMode(subject, { departmentIds: toggle(rule.departmentIds, d.id) }), d.id))}
            </div>
            <p className="pt-1 text-xs font-medium text-muted-foreground">Also these people</p>
            <div className="flex flex-wrap gap-1.5">
              {employees.filter(e => !(subject.type === 'employee' && e.id === subject.id) && !e.isAdmin).map(e =>
                chip(rule.employeeIds.includes(e.id), label(e), () => void saveMode(subject, { employeeIds: toggle(rule.employeeIds, e.id) }), e.id))}
            </div>
          </div>
        )}

        {!(subject.type === 'employee' && officeSide.has(subject.id)) && (
          <button type="button" role="switch" aria-checked={seen} onClick={() => void toggleSeen(subject)}
            className="flex w-full items-center gap-3 rounded-xl border border-border px-3 py-2.5 text-left hover:bg-muted/50">
            <EyeOff className={`h-4 w-4 shrink-0 ${seen ? 'text-violet-500' : 'text-muted-foreground'}`} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm">Hide office&apos;s &ldquo;Seen&rdquo;</span>
              <span className="block text-xs text-muted-foreground">{seen ? 'They do not see when the office has read their messages.' : 'They see when the office has read their messages.'}</span>
            </span>
            <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${seen ? 'bg-violet-500' : 'bg-muted-foreground/30'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${seen ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
          </button>
        )}
      </div>
    )
  }

  // People shown: those with a rule of their own, and those just added here.
  const personIds = [...new Set([
    ...rules.filter(r => r.subjectType === 'employee').map(r => r.subjectId),
    ...receipts.filter(r => r.subjectType === 'employee').map(r => r.subjectId),
    ...added,
  ])]
  const people = personIds.map(id => employees.find(e => e.id === id)).filter((e): e is NonNullable<typeof e> => !!e && !e.isAdmin)
  const addable = employees.filter(e => !e.isAdmin && !personIds.includes(e.id))
  const removePerson = async (id: string) => {
    const s: Subject = { type: 'employee', id }
    setAdded(added.filter(x => x !== id))
    if (ruleFor(s)) await saveMode(s, null)
    if (hidesSeen(s)) await toggleSeen(s)
  }

  return (
    <div className="space-y-5 pb-10">
      <Header title="Chat Access" subtitle="Who can chat with whom, and who sees the office's “Seen”" crumbLabel="Chat Access" />
      <div className="mx-auto max-w-3xl space-y-6 px-4 sm:px-6">
        <Link href="/dashboard/chat" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to chat
        </Link>

        {!settings.ready && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
            The chat upgrade has not been applied to the database yet, so rules cannot be saved.
          </p>
        )}

        <div className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" />
          <div className="space-y-1">
            <p>Set each <b className="text-foreground">department</b> once. Add a <b className="text-foreground">person</b> only when they should differ from their department.</p>
            <p>Admins can always chat with anyone. &ldquo;Office&rdquo; means: {officeLabel}.</p>
            <details className="pt-1">
              <summary className="cursor-pointer text-xs font-medium text-foreground">More details</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                <li>Both sides must be allowed: if Social Media is &ldquo;Own team&rdquo;, people outside cannot message them either.</li>
                <li>It controls who a person can find, start a direct chat with, and add to a group.</li>
                <li>Unit teams (Departments &amp; Brands) come first: unit members chat with their unit, the office team and admins.</li>
                <li>&ldquo;Hide office&apos;s Seen&rdquo; hides the seen, delivered and played marks of the office from those people.</li>
              </ul>
            </details>
          </div>
        </div>

        {message && (
          <p className={`flex items-center gap-1.5 text-sm ${message.ok ? 'text-green-500' : 'text-red-500'}`}>
            {message.ok ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />} {message.text}
          </p>
        )}

        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Departments</h2>
          {departments.length === 0 && <p className="text-sm text-muted-foreground">No departments are set up yet (Settings → Departments).</p>}
          {departments.map(d => {
            const count = employees.filter(e => e.departmentIds.includes(d.id)).length
            return card({ subject: { type: 'department', id: d.id }, title: d.name, icon: Building2,
              sub: `${count} ${count === 1 ? 'person' : 'people'}`, defaultHelp: CHOICES[0].help })
          })}
        </section>

        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">People who differ from their department</h2>
            {addable.length > 0 && (
              <div className="ml-auto flex items-center gap-2">
                <Plus className="h-4 w-4 text-muted-foreground" />
                <Select aria-label="Add a person" value="" onChange={e => { const id = e.target.value; if (id) setAdded([...added, id]) }}
                  className="h-9 rounded-lg border border-border bg-secondary px-2 text-sm">
                  <option value="">Add a person…</option>
                  {addable.map(e => <option key={e.id} value={e.id}>{label(e)}</option>)}
                </Select>
              </div>
            )}
          </div>
          {people.length === 0 && <p className="text-sm text-muted-foreground">Nobody yet. Everyone follows their department.</p>}
          {people.map(e => {
            const eff = effectiveRule(ctx, e.id)
            const fromDept = eff && eff.source === 'department' ? CHOICES.find(c => c.mode === eff.mode)?.label : null
            return card({ subject: { type: 'employee', id: e.id }, title: label(e), icon: User,
              sub: e.departmentIds.map(deptName).join(', ') || 'No department',
              defaultHelp: fromDept ? `Follows their department: ${fromDept}.` : 'Follows their department (default).',
              onRemove: () => void removePerson(e.id) })
          })}
        </section>
      </div>
    </div>
  )
}
