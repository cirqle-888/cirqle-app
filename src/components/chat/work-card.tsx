'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { BellRing, CalendarDays, Check, ChevronDown, ClipboardList, ExternalLink, FileText, Inbox, Loader2, UserRound } from 'lucide-react'
import { getWorkCard, setWorkCardAssignees, setWorkCardStatus } from '@/app/(dashboard)/dashboard/chat/work-card-actions'
import { ImageViewer } from './plus/image-viewer'
import { KIND_LABEL, nextStep, statusTone, type StatusTone, type WorkCard, type WorkCardKind } from '@/lib/chat/work-card'

const TONE: Record<StatusTone, string> = {
  todo: 'bg-slate-500/15 text-slate-600 dark:text-slate-300',
  doing: 'bg-blue-500/15 text-blue-600 dark:text-blue-300',
  waiting: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  done: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  off: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
}

const ICON: Record<WorkCardKind, typeof ClipboardList> = { task: ClipboardList, request: Inbox, plan_item: FileText, plan: CalendarDays }

function shortDate(iso: string, monthOnly: boolean): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleDateString(undefined, monthOnly ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' })
}

/**
 * The task, request, post or plan this room is about, kept at the top of the
 * chat. One line when closed; a tap opens it to change the status or who it
 * is assigned to, right there. It opens in place (no overlay), so it never
 * sits over the message box and Back has nothing extra to close.
 */
export function WorkCardBar({ conversationId, people, show, refreshKey, onError }: {
  conversationId: string
  /** People in this room who can be assigned. */
  people: { employeeId: string; cqid: string }[]
  /** How a CQID is shown to this person. */
  show: (cqid: string) => string
  /** Changes when the room gets a new system line: someone may have changed the work. */
  refreshKey: string
  onError: (message: string) => void
}) {
  // Kept with the room it was read for, so another room never shows the last one's card.
  const [read, setRead] = useState<{ room: string; card: WorkCard | null } | null>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const turn = ++latest.current
    const res = await getWorkCard(conversationId)
    if (turn !== latest.current) return
    setRead({ room: conversationId, card: res.ok ? res.data : null })
  }, [conversationId])

  useEffect(() => { void load() }, [load, refreshKey])

  const card = read?.room === conversationId ? read.card : null
  if (!card) return null
  return (
    <WorkCardView key={conversationId} card={card} people={people} show={show}
      onStatus={async value => {
        const res = await setWorkCardStatus(conversationId, value)
        if (!res.ok) { onError(res.error); return false }
        await load(); return true
      }}
      onAssign={async (ids, alert) => {
        const res = await setWorkCardAssignees(conversationId, ids, { alert })
        if (!res.ok) { onError(res.error); return false }
        await load(); return true
      }} />
  )
}

/** The card itself, given its data: what WorkCardBar shows once it has read the work. */
export function WorkCardView({ card, people, show, onStatus, onAssign }: {
  card: WorkCard
  people: { employeeId: string; cqid: string }[]
  show: (cqid: string) => string
  onStatus: (value: string) => Promise<boolean>
  onAssign: (employeeIds: string[], alert: boolean) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[] | null>(null)
  const [viewing, setViewing] = useState<string | null>(null)
  const [alert, setAlert] = useState(true)
  const pictures = card.references.filter(r => r.image)
  const links = card.references.filter(r => !r.image)

  const Icon = ICON[card.kind]
  const step = nextStep(card)
  const canEdit = card.statusOptions.length > 0 || card.canAssign
  const assigned = card.assignees.map(a => a.employeeId)
  const choice = picked ?? assigned
  const changed = picked !== null && (picked.length !== assigned.length || picked.some(id => !assigned.includes(id)))

  const changeStatus = async (value: string) => {
    setBusy(value)
    await onStatus(value)
    setBusy(null)
  }
  const toggle = (id: string) => {
    if (!card.multiAssign) { setPicked(choice.includes(id) ? [] : [id]); return }
    setPicked(choice.includes(id) ? choice.filter(x => x !== id) : [...choice, id])
  }
  const saveAssignees = async () => {
    if (!picked) return
    setBusy('assign')
    const ok = await onAssign(picked, alert)
    setBusy(null)
    if (ok) setPicked(null)
  }

  return (
    <div className="border-b border-border bg-primary/[0.06]">
      <div className="flex items-center gap-2 px-3 py-1.5 sm:px-4">
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <Icon className="h-4 w-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold leading-tight">
              <span className="text-muted-foreground">{KIND_LABEL[card.kind]}{card.ref ? ` ${card.ref}` : ''} · </span>{card.title}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-tight text-muted-foreground">
              {card.client && <span className="truncate">{card.client}</span>}
              {card.date && <span>{card.dateLabel} {shortDate(card.date, card.kind === 'plan')}</span>}
              {card.assignees.length > 0 && <span className="truncate">{card.assignees.map(a => show(a.cqid)).join(', ')}</span>}
            </span>
          </span>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE[statusTone(card.status)]}`}>{card.statusLabel}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {/* The usual next step, one tap away; every other move stays inside the card. */}
        {step && (
          <button type="button" disabled={busy !== null} onClick={() => void changeStatus(step.value)}
            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {busy === step.value ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}{step.label}
          </button>
        )}
      </div>

      {open && (
        <div className="max-h-[45vh] space-y-3 overflow-y-auto border-t border-border/60 px-3 py-2.5 sm:px-4">
          {card.service && <p className="text-[11px] text-muted-foreground">{card.service}</p>}

          {card.statusOptions.length > 0 && (
            <div>
              <p className="mb-1 text-[11px] font-medium text-muted-foreground">Move to</p>
              <div className="flex flex-wrap gap-1.5">
                {card.statusOptions.map(o => (
                  <button key={o.value} type="button" disabled={busy !== null} onClick={() => void changeStatus(o.value)}
                    className={`inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs font-medium disabled:opacity-50 ${TONE[statusTone(o.value)]}`}>
                    {busy === o.value && <Loader2 className="h-3 w-3 animate-spin" />}{o.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {card.canAssign && people.length > 0 && (
            <div>
              <p className="mb-1 flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                <UserRound className="h-3 w-3" />Assigned to{card.multiAssign ? '' : ' (one person)'}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {people.map(p => {
                  const on = choice.includes(p.employeeId)
                  return (
                    <button key={p.employeeId} type="button" disabled={busy !== null} onClick={() => toggle(p.employeeId)} aria-pressed={on}
                      className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-3 text-xs disabled:opacity-50 ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-muted'}`}>
                      {on && <Check className="h-3 w-3" />}{show(p.cqid)}
                    </button>
                  )
                })}
              </div>
              {changed && (
                <label className="mt-2 flex min-h-8 items-center gap-2 text-xs">
                  <input type="checkbox" checked={alert} onChange={e => setAlert(e.target.checked)} className="h-4 w-4 accent-[var(--primary)]" />
                  <BellRing className="h-3.5 w-3.5 text-amber-500" />Alert them: ring their phone, like a reminder
                </label>
              )}
              {changed && (
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy !== null} onClick={() => void saveAssignees()}
                    className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50">
                    {busy === 'assign' && <Loader2 className="h-3 w-3 animate-spin" />}Save
                  </button>
                  <button type="button" disabled={busy !== null} onClick={() => setPicked(null)}
                    className="min-h-8 rounded-lg border border-border px-3 text-xs hover:bg-muted">Cancel</button>
                </div>
              )}
            </div>
          )}

          {card.references.length > 0 && (
            <div>
              <p className="mb-1 text-[11px] font-medium text-muted-foreground">References</p>
              {pictures.length > 0 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {pictures.map(r => (
                    <button key={r.url} type="button" onClick={() => setViewing(r.url)} aria-label="Open reference picture"
                      className="h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-border bg-muted">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={r.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
              {links.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {links.map(r => (
                    <a key={r.url} href={r.url} target="_blank" rel="noopener noreferrer"
                      className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-full border border-border bg-background px-3 text-xs hover:bg-muted">
                      <ExternalLink className="h-3 w-3 shrink-0" /><span className="truncate">{r.label}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {!canEdit && <p className="text-[11px] text-muted-foreground">You can follow this here. Changing it needs access to its page.</p>}

          <Link href={card.href} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs hover:bg-muted">
            <ExternalLink className="h-3.5 w-3.5" />Open full {KIND_LABEL[card.kind].toLowerCase()}
          </Link>
        </div>
      )}
      {viewing && (
        <ImageViewer images={pictures.map(r => ({ id: r.url, url: r.url, name: r.label }))} startId={viewing} onClose={() => setViewing(null)} />
      )}
    </div>
  )
}
