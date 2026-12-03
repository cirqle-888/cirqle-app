'use client'

/**
 * Set a reminder for everyone in the room: what for, and when — now, a quick
 * pick, or a time. At that time it is posted in the chat and every member's
 * device rings. A client room also offers its planned social posts, so
 * "Post on Instagram: Diwali reel" is one tap.
 */

import { useEffect, useMemo, useState, useTransition } from 'react'
import { BellRing, CalendarClock, Loader2, Trash2, Users, Volume2, VolumeX, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import {
  cancelReminder, createReminder, listReminders, plannedPostsForReminder, type ChatReminder, type PlannedPostPick,
} from '@/app/(dashboard)/dashboard/chat/actions-plus'
import { reminderPresets, validateReminder } from '@/lib/chat/reminder-text'

const shell = 'bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full shadow-2xl overflow-hidden flex flex-col min-h-0 max-h-[88dvh]'
const field = 'w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus:border-foreground/40'

function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const stamp = (iso: string) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export function ReminderDialog({ conversationId, initialText = '', clientRoom = false, showName, onClose, onDone, about = null, members = [], meId = null, initialRecipients = [] }: {
  conversationId: string
  initialText?: string
  /** Set from a message's menu: the message it is about, quoted when posted. */
  about?: { messageId: string; who: string; preview: string } | null
  /** People in the chat, to pick who it is for. Empty: the whole room only. */
  members?: { employeeId: string; cqid: string }[]
  meId?: string | null
  /** Who it starts out being for (e.g. the people who have not seen a message yet). */
  initialRecipients?: string[]
  /** A client's room: offer its planned posts. */
  clientRoom?: boolean
  showName?: (name?: string | null, cqid?: string | null) => string
  onClose: () => void
  /** Set (or sent now). The parent flashes a line and clears the draft. */
  onDone: (reminder: ChatReminder, now: boolean) => void
}) {
  const [title, setTitle] = useState(initialText)
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(false)
  const [ring, setRing] = useState(true)
  /** Employee ids it is for; empty = everyone in the chat. */
  const [who, setWho] = useState<string[]>(initialRecipients)
  const toggleWho = (id: string) => setWho(w => (w.includes(id) ? w.filter(x => x !== id) : [...w, id]))
  const [now] = useState(() => new Date())
  const presets = useMemo(() => reminderPresets(now), [now])
  /** 'now' | a preset's label | 'custom' */
  const [choice, setChoice] = useState<string>('now')
  const [when, setWhen] = useState(() => localInput(presets[presets.length - 1][1]))
  const [upcoming, setUpcoming] = useState<ChatReminder[] | null>(null)
  const [posts, setPosts] = useState<PlannedPostPick[] | null>(null)
  const [error, setError] = useState('')
  const [pending, start] = useTransition()

  useEffect(() => {
    let alive = true
    listReminders(conversationId).then(r => { if (alive) setUpcoming(r.ok ? r.data : []) }).catch(() => { if (alive) setUpcoming([]) })
    if (clientRoom) plannedPostsForReminder(conversationId).then(r => { if (alive) setPosts(r.ok ? r.data : []) }).catch(() => { if (alive) setPosts([]) })
    return () => { alive = false }
  }, [conversationId, clientRoom])

  const remindAt: string | null = choice === 'now' ? null
    : choice === 'custom' ? (when ? new Date(when).toISOString() : '')
    : (presets.find(p => p[0] === choice)?.[1].toISOString() ?? null)
  const valid = validateReminder({ title, note, remindAt })

  const pickPost = (p: PlannedPostPick) => {
    setTitle(p.title)
    setChoice('custom')
    setWhen(localInput(new Date(p.remindAt)))
  }

  const submit = () => start(async () => {
    setError('')
    try {
      const res = await createReminder(conversationId, { title, note: showNote ? note : null, remindAt, ring, messageId: about?.messageId ?? null, recipients: who.length ? who : null })
      if (!res.ok) { setError(res.error); return }
      onDone(res.data, remindAt === null)
    } catch { setError('Could not set the reminder. Try again.') }
  })

  const cancel = async (r: ChatReminder) => {
    try {
      const res = await cancelReminder(r.id)
      if (!res.ok) { setError(res.error); return }
      setUpcoming(list => (list ?? []).filter(x => x.id !== r.id))
    } catch { setError('Could not cancel that reminder.') }
  }

  const chip = (on: boolean) => `rounded-full border px-3 py-1 text-xs ${on ? 'border-amber-500/70 bg-amber-500/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 font-semibold"><BellRing className="h-4 w-4 text-amber-500" /> {about ? 'Remind about this message' : 'Reminder for this chat'}</h2>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{who.length ? 'Posted here and rung on their phones at the time' : 'Posted here and rung on everyone\'s phone at the time'}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {about && (
            <div className="rounded-lg border-l-2 border-l-amber-500 bg-muted/50 px-2.5 py-1.5">
              <p className="text-[11px] font-medium text-foreground/80">{about.who}</p>
              <p className="truncate text-xs text-muted-foreground">{about.preview || 'Message'}</p>
            </div>
          )}
          <textarea value={title} onChange={e => setTitle(e.target.value)} rows={2} placeholder={about ? 'What should they do? e.g. Review and approve this design' : 'What should everyone remember?'} autoFocus
            className={`${field} resize-none`} />
          {showNote
            ? <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="A note (optional)" className={`${field} resize-none`} />
            : <button type="button" onClick={() => setShowNote(true)} className="text-xs text-muted-foreground hover:text-foreground">+ Add a note</button>}

          {posts && posts.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Planned posts</p>
              <div className="flex flex-wrap gap-1.5">
                {posts.map(p => (
                  <button key={p.id} type="button" onClick={() => pickPost(p)} title={`Rings at 9:00 am on ${p.date}`}
                    className="max-w-full truncate rounded-lg border border-border px-2.5 py-1 text-left text-xs hover:bg-muted">
                    <span className="text-muted-foreground">{new Date(p.remindAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · </span>{p.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          {members.length > 0 && (
            <div>
              <p className="mb-1.5 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"><Users className="h-3 w-3" /> Who</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setWho([])} className={chip(who.length === 0)}>Everyone</button>
                {members.map(m => (
                  <button key={m.employeeId} type="button" onClick={() => toggleWho(m.employeeId)} className={chip(who.includes(m.employeeId))}>
                    {showName ? showName(null, m.cqid) : m.cqid}{m.employeeId === meId ? ' (me)' : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">When</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setChoice('now')} className={chip(choice === 'now')}>Now</button>
              {presets.map(([label]) => (
                <button key={label} type="button" onClick={() => setChoice(label)} className={chip(choice === label)}>{label}</button>
              ))}
              <button type="button" onClick={() => setChoice('custom')} className={`${chip(choice === 'custom')} inline-flex items-center gap-1`}><CalendarClock className="h-3 w-3" /> Pick a time</button>
            </div>
            {choice === 'custom' && (
              <input type="datetime-local" value={when} min={localInput(now)} onChange={e => setWhen(e.target.value)} className={`${field} mt-2`} />
            )}
          </div>

          <button type="button" onClick={() => setRing(r => !r)} className="flex w-full items-center gap-3 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-muted">
            {ring ? <Volume2 className="h-4 w-4 text-amber-500" /> : <VolumeX className="h-4 w-4 text-muted-foreground" />}
            <span className="min-w-0 flex-1">
              <span className="block">{ring ? 'Rings until someone taps it' : 'A normal alert sound'}</span>
              <span className="block text-xs text-muted-foreground">{ring ? 'A long ringing tone on every phone and screen' : 'One chime, like any other alert'}</span>
            </span>
            <span className={`h-5 w-9 rounded-full p-0.5 transition-colors ${ring ? 'bg-amber-500' : 'bg-muted-foreground/30'}`}><span className={`block h-4 w-4 rounded-full bg-white transition-transform ${ring ? 'translate-x-4' : ''}`} /></span>
          </button>

          {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
          <button disabled={!valid.ok || pending} onClick={submit}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
            {choice === 'now' ? 'Send to the chat now' : 'Set reminder'}
          </button>
          {!valid.ok && title.trim() && <p className="text-xs text-muted-foreground">{valid.error}</p>}

          <div className="border-t border-border pt-3">
            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Coming up in this chat</p>
            {!upcoming ? <p className="text-xs text-muted-foreground">Loading…</p>
              : upcoming.length === 0 ? <p className="text-xs text-muted-foreground">No reminders set yet.</p>
              : upcoming.map(r => (
                <div key={r.id} className="flex items-start gap-2 rounded-lg px-1 py-1.5">
                  <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-muted-foreground">{stamp(r.remindAt)}{r.createdByCqid ? ` · ${showName ? showName(null, r.createdByCqid) : r.createdByCqid}` : ''}</span>
                    <span className="line-clamp-2 text-sm">{r.title}</span>
                  </span>
                  {r.canCancel && (
                    <button aria-label="Cancel this reminder" onClick={() => void cancel(r)} className="rounded p-1.5 text-muted-foreground hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
                  )}
                </div>
              ))}
          </div>
        </div>
      </div>
    </ModalOverlay>
  )
}
