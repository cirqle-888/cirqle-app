'use client'

/**
 * Set a reminder for everyone in the room: what for, and when — now, a quick
 * pick, or a time. At that time it is posted in the chat and every member's
 * device rings. A client room also offers its planned social posts, so
 * "Post on Instagram: Diwali reel" is one tap.
 *
 * Kept minimal: what, when, and the button. Who it is for, the ringing, a
 * note, planned posts and what is coming up sit behind "More options".
 */

import { useEffect, useMemo, useState, useTransition } from 'react'
import { BellRing, CalendarClock, ChevronDown, Loader2, SlidersHorizontal, Trash2, Users, Volume2, VolumeX, X } from 'lucide-react'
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
  /** The advanced part: who, ringing, note, planned posts, what is coming up. Open when it starts out targeted. */
  const [more, setMore] = useState(initialRecipients.length > 0)
  const [allPosts, setAllPosts] = useState(false)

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

  const chip = (on: boolean) => `rounded-full border px-3 py-1.5 text-[13px] ${on ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground hover:text-foreground'}`
  const label = 'mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground'
  const whoLabel = who.length === 0 ? 'Everyone' : who.length === 1 ? (() => { const m = members.find(x => x.employeeId === who[0]); return m ? (showName ? showName(null, m.cqid) : m.cqid) : '1 person' })() : `${who.length} people`
  const summary = [whoLabel, ring ? 'Rings' : 'Chime', ...(upcoming && upcoming.length ? [`${upcoming.length} coming up`] : [])].join(' · ')
  const shownPosts = posts ? (allPosts ? posts : posts.slice(0, 3)) : []

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className={`${shell} max-w-md`}>
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-4">
          <h2 className="flex items-center gap-2 text-base font-semibold"><BellRing className="h-4 w-4 text-amber-500" /> {about ? 'Remind about this message' : 'Reminder'}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-5 pt-1">
          {about && (
            <div className="rounded-lg border-l-2 border-l-amber-500 bg-muted/50 px-2.5 py-1.5">
              <p className="text-[11px] font-medium text-foreground/80">{about.who}</p>
              <p className="truncate text-xs text-muted-foreground">{about.preview || 'Message'}</p>
            </div>
          )}
          <textarea value={title} onChange={e => setTitle(e.target.value)} rows={2} placeholder={about ? 'What should they do?' : 'Remind about…'} autoFocus
            className={`${field} resize-none text-[15px]`} />

          <div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setChoice('now')} className={chip(choice === 'now')}>Now</button>
              {presets.map(([l]) => (
                <button key={l} type="button" onClick={() => setChoice(l)} className={chip(choice === l)}>{l}</button>
              ))}
              <button type="button" onClick={() => setChoice('custom')} className={`${chip(choice === 'custom')} inline-flex items-center gap-1`}><CalendarClock className="h-3.5 w-3.5" /> Pick</button>
            </div>
            {choice === 'custom' && (
              <input type="datetime-local" value={when} min={localInput(now)} onChange={e => setWhen(e.target.value)} className={`${field} mt-2`} />
            )}
          </div>

          {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
          <button disabled={!valid.ok || pending} onClick={submit}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl gradient-bg text-sm font-medium text-white disabled:opacity-50">
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
            {choice === 'now' ? 'Send now' : 'Set reminder'}
          </button>
          {!valid.ok && title.trim() && <p className="text-xs text-muted-foreground">{valid.error}</p>}

          {/* Everything else, folded away: the defaults are shown so nothing is a surprise. */}
          <button type="button" onClick={() => setMore(v => !v)} aria-expanded={more}
            className="flex w-full items-center gap-2 border-t border-border pt-3 text-left text-sm text-muted-foreground hover:text-foreground">
            <SlidersHorizontal className="h-4 w-4" />
            <span className="font-medium text-foreground/80">More options</span>
            <span className="min-w-0 flex-1 truncate text-xs">{summary}</span>
            <ChevronDown className={`h-4 w-4 transition-transform ${more ? 'rotate-180' : ''}`} />
          </button>

          {more && (
            <div className="space-y-4">
              {members.length > 0 && (
                <div>
                  <p className={`${label} flex items-center gap-1`}><Users className="h-3 w-3" /> Who</p>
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

              <button type="button" onClick={() => setRing(r => !r)} className="flex w-full items-center gap-3 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-muted">
                {ring ? <Volume2 className="h-4 w-4 text-amber-500" /> : <VolumeX className="h-4 w-4 text-muted-foreground" />}
                <span className="min-w-0 flex-1">{ring ? 'Rings until someone taps it' : 'One chime, like any alert'}</span>
                <span className={`h-5 w-9 rounded-full p-0.5 transition-colors ${ring ? 'bg-amber-500' : 'bg-muted-foreground/30'}`}><span className={`block h-4 w-4 rounded-full bg-white transition-transform ${ring ? 'translate-x-4' : ''}`} /></span>
              </button>

              {showNote
                ? <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="A note (optional)" className={`${field} resize-none`} />
                : <button type="button" onClick={() => setShowNote(true)} className="text-xs text-muted-foreground hover:text-foreground">+ Add a note</button>}

              {!about && posts && posts.length > 0 && (
                <div>
                  <p className={label}>From the post plan</p>
                  <div className="space-y-1">
                    {shownPosts.map(p => (
                      <button key={p.id} type="button" onClick={() => pickPost(p)} title={`Rings at 9:00 am on ${p.date}`}
                        className="flex w-full items-baseline gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted">
                        <span className="w-12 shrink-0 text-xs text-muted-foreground">{new Date(p.remindAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                        <span className="min-w-0 flex-1 truncate">{p.title}</span>
                      </button>
                    ))}
                  </div>
                  {posts.length > 3 && (
                    <button type="button" onClick={() => setAllPosts(v => !v)} className="mt-1 px-2 text-xs font-medium text-primary hover:underline">
                      {allPosts ? 'Show fewer' : `Show all ${posts.length}`}
                    </button>
                  )}
                </div>
              )}

              {upcoming && upcoming.length > 0 && (
                <div>
                  <p className={label}>Coming up in this chat</p>
                  {upcoming.map(r => (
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
              )}
            </div>
          )}
        </div>
      </div>
    </ModalOverlay>
  )
}
