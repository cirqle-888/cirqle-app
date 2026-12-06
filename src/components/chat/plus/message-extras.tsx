'use client'

import { useMemo, useState } from 'react'
import { BarChart3, BellRing, Check, ClipboardList, Forward, MessageSquare } from 'lucide-react'
import { splitLinks, type LinkPreview, type TextSegment } from '@/lib/chat/links'
import { splitMentions, type MentionSegment, type MentionSigil } from '@/lib/chat/mention-render'
import { pollTotals, type PollData } from '@/lib/chat/polls'

/** What a mention chip shows: the person's name (or CQID) or the room's name, and whether it is me. */
export interface MentionInfo { label: string; me?: boolean; room?: boolean; onClick?: () => void }
export type MentionResolver = (handle: string, sigil: MentionSigil) => MentionInfo | null

/**
 * Message text with its links made clickable and its @mentions drawn as chips.
 * `trailing` (the time and ticks) floats at the end of the last line when it
 * fits there and drops below when it does not, as in WhatsApp.
 */
export function RichText({ text, mention, className = 'text-sm leading-relaxed', trailing }: {
  text: string; mention?: MentionResolver; className?: string; trailing?: React.ReactNode
}) {
  const parts = useMemo<(TextSegment | MentionSegment)[]>(() => {
    const links = splitLinks(text)
    if (!mention) return links
    return links.flatMap<TextSegment | MentionSegment>(p => p.type === 'link' ? [p] : splitMentions(p.text, (h, sigil) => mention(h, sigil) !== null))
  }, [text, mention])
  return (
    <p className={`whitespace-pre-wrap break-words ${trailing ? 'flow-root' : ''} ${className}`}>
      {parts.map((p, i) => {
        if (p.type === 'link') return <a key={i} href={p.url} target="_blank" rel="noopener noreferrer nofollow" className="text-sky-500 underline underline-offset-2 hover:text-sky-400 [overflow-wrap:anywhere]">{p.text}</a>
        if (p.type === 'mention') {
          const info = mention?.(p.handle, p.sigil)
          if (info) return <MentionChip key={i} info={info} handle={p.text} />
        }
        return <span key={i}>{p.text}</span>
      })}
      {trailing}
    </p>
  )
}

/** `@Name` or `#room` as a link-like chip; brighter when it is me. A tap opens the person's chat or the room. */
function MentionChip({ info, handle }: { info: MentionInfo; handle: string }) {
  // On a solid violet bubble (my messages) the bubble's `[&_[data-mention]]` rules override these colours.
  const cls = `inline rounded-md px-1 py-px font-medium leading-snug ${info.me
    ? 'bg-amber-500/25 text-amber-700 dark:text-amber-300'
    : info.room
      ? 'bg-violet-500/15 text-violet-700 hover:bg-violet-500/25 dark:text-violet-300'
      : 'bg-sky-500/15 text-sky-600 hover:bg-sky-500/25 dark:text-sky-300'}`
  const label = `${info.room ? '#' : '@'}${info.label}`
  const title = info.room ? `Open ${handle}` : info.me ? handle : `Message ${handle}`
  if (!info.onClick) return <span data-mention className={cls} title={handle}>{label}</span>
  return <button type="button" data-mention onClick={info.onClick} className={`${cls} cursor-pointer`} title={title}>{label}</button>
}

/** A reminder's message: what it is for and when it was set to ring. */
export interface ReminderMeta { id: string; title: string; note?: string | null; remindAt: string; ring?: boolean; byCqid?: string | null; forCqids?: string[]; messageId?: string | null }

export function readReminder(metadata: Record<string, unknown> | null | undefined): ReminderMeta | null {
  const r = metadata?.reminder
  if (!r || typeof r !== 'object') return null
  const o = r as Record<string, unknown>
  if (typeof o.title !== 'string' || typeof o.remindAt !== 'string') return null
  return {
    id: typeof o.id === 'string' ? o.id : '',
    title: o.title,
    note: typeof o.note === 'string' ? o.note : null,
    remindAt: o.remindAt,
    ring: o.ring !== false,
    byCqid: typeof o.byCqid === 'string' ? o.byCqid : null,
    forCqids: Array.isArray(o.forCqids) ? o.forCqids.filter((c): c is string => typeof c === 'string') : [],
    messageId: typeof o.messageId === 'string' ? o.messageId : null,
  }
}

/** The bubble for a reminder that has gone off: bell, title, note and time. */
export function ReminderCard({ reminder, setBy, mention }: { reminder: ReminderMeta; setBy?: string | null; mention?: MentionResolver }) {
  const when = new Date(reminder.remindAt)
  const stamp = Number.isNaN(when.getTime()) ? '' : when.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  return (
    <div className="my-0.5 w-full max-w-sm rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">
        <BellRing className="h-3.5 w-3.5" /> Reminder{stamp ? ` · ${stamp}` : ''}
      </p>
      <p className="mt-0.5 text-sm font-semibold leading-snug">{reminder.title}</p>
      {reminder.note && <RichText text={reminder.note} mention={mention} />}
      {reminder.forCqids && reminder.forCqids.length > 0 && (
        <div className="mt-1 text-xs"><RichText text={`For ${reminder.forCqids.map(c => `@${c}`).join(" ")}`} mention={mention} /></div>
      )}
      {setBy && <p className="mt-1 text-[11px] text-muted-foreground">Set by {setBy}</p>}
    </div>
  )
}

/** The card under a message that carries a link: site, title, a line of text and the page's picture. */
/** The badge colour for a site the team shares all day. */
const BRAND_BADGE: Record<NonNullable<LinkPreview['brand']>, string> = {
  figma: 'bg-[#a259ff] text-white',
  google: 'bg-[#1a73e8] text-white',
  canva: 'bg-[#00c4cc] text-white',
}
const BRAND_LETTER: Record<NonNullable<LinkPreview['brand']>, string> = { figma: 'F', google: 'G', canva: 'C' }

export function LinkPreviewCard({ preview }: { preview: LinkPreview }) {
  const [imgOk, setImgOk] = useState(true)
  const brand = preview.brand ?? null
  return (
    <a href={preview.url} target="_blank" rel="noopener noreferrer nofollow"
      className="mt-1.5 flex max-w-sm overflow-hidden rounded-xl border border-border bg-muted/40 hover:bg-muted">
      {brand && !(preview.image && imgOk) && (
        <span aria-hidden className={`flex w-12 shrink-0 items-center justify-center text-lg font-bold ${BRAND_BADGE[brand]}`}>{BRAND_LETTER[brand]}</span>
      )}
      <span className="min-w-0 flex-1 px-3 py-2">
        {preview.site && (
          <span className={`inline-block max-w-full truncate rounded px-1 text-[10px] font-semibold uppercase tracking-wide ${brand ? BRAND_BADGE[brand] : 'text-muted-foreground'}`}>{preview.site}</span>
        )}
        <span className="line-clamp-2 text-sm font-medium">{preview.title}</span>
        {preview.description && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{preview.description}</span>}
      </span>
      {preview.image && imgOk && (
        // A third-party picture — loaded straight from its own site, no referrer sent.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setImgOk(false)}
          className="h-auto w-24 shrink-0 object-cover" />
      )}
    </a>
  )
}

/** A task posted into a room (messages.metadata.taskCard): what it is, and a way into its own discussion. */
export interface TaskCardMeta { taskId: string; taskNumber: number | null; title: string; status: string; taskDate: string | null; threadId: string | null }

export function readTaskCard(metadata: Record<string, unknown> | null | undefined): TaskCardMeta | null {
  const t = metadata?.taskCard as Partial<TaskCardMeta> | undefined
  if (!t || typeof t.taskId !== 'string' || typeof t.title !== 'string') return null
  return { taskId: t.taskId, taskNumber: typeof t.taskNumber === 'number' ? t.taskNumber : null, title: t.title, status: typeof t.status === 'string' ? t.status : 'pending', taskDate: typeof t.taskDate === 'string' ? t.taskDate : null, threadId: typeof t.threadId === 'string' ? t.threadId : null }
}

export const TASK_STATUS_LABEL: Record<string, string> = { pending: 'Pending', in_progress: 'In progress', delivered: 'Delivered', done: 'Done', invoiced: 'Invoiced', cancelled: 'Cancelled' }

export function TaskCard({ task, onOpenThread, onOpenTask }: { task: TaskCardMeta; onOpenThread?: (conversationId: string) => void; onOpenTask?: () => void }) {
  const due = task.taskDate ? new Date(task.taskDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null
  return (
    <div data-task-card className="mt-1.5 max-w-sm rounded-xl border border-border bg-background/70 px-3 py-2 text-foreground shadow-sm">
      <div className="flex items-start gap-2">
        <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Task{task.taskNumber ? ` #${task.taskNumber}` : ''}</p>
          <p className="text-sm font-medium leading-snug">{task.title}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="rounded-full bg-muted px-2 py-0.5">{TASK_STATUS_LABEL[task.status] ?? task.status}</span>
            {due && <span>Due {due}</span>}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {task.threadId && onOpenThread && (
          <button type="button" onClick={() => onOpenThread(task.threadId!)}
            className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-700">
            <MessageSquare className="h-3.5 w-3.5" /> Open discussion
          </button>
        )}
        {onOpenTask && (
          <button type="button" onClick={onOpenTask} className="rounded-full border border-border px-3 py-1 text-xs hover:bg-muted">Open task</button>
        )}
      </div>
    </div>
  )
}

export function ForwardedTag() {
  return <span className="mb-0.5 flex items-center gap-1 text-[11px] italic text-muted-foreground"><Forward className="h-3 w-3" /> Forwarded</span>
}

/** A poll: tap an option to vote, tap again to take the vote back. Results show to everyone. */
export function PollCard({ poll, meId, onVote, nameOf }: {
  poll: PollData
  meId: string
  onVote: (optionIds: string[]) => void
  nameOf?: (employeeId: string) => string
}) {
  const totals = pollTotals(poll)
  const mine = poll.options.filter(o => (poll.votes[o.id] ?? []).includes(meId)).map(o => o.id)
  const [showWho, setShowWho] = useState(false)
  const toggle = (id: string) => {
    if (poll.multi) onVote(mine.includes(id) ? mine.filter(x => x !== id) : [...mine, id])
    else onVote(mine.includes(id) ? [] : [id])
  }
  return (
    <div className="mt-1 w-full max-w-sm rounded-xl border border-border bg-muted/30 p-3">
      <p className="flex items-start gap-2 text-sm font-semibold"><BarChart3 className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" />{poll.question}</p>
      <p className="mb-2 mt-0.5 pl-6 text-[11px] text-muted-foreground">{poll.multi ? 'Choose one or more' : 'Choose one'}</p>
      <div className="space-y-1.5">
        {poll.options.map(o => {
          const n = totals.byOption[o.id] ?? 0
          const chosen = mine.includes(o.id)
          const pct = totals.voters ? Math.round((n / totals.voters) * 100) : 0
          return (
            <button key={o.id} type="button" onClick={() => toggle(o.id)}
              className={`relative block w-full overflow-hidden rounded-lg border px-3 py-2 text-left text-sm transition-colors ${chosen ? 'border-violet-500/60' : 'border-border hover:border-foreground/30'}`}>
              <span className="absolute inset-y-0 left-0 bg-violet-500/15 transition-[width] duration-300" style={{ width: `${pct}%` }} />
              <span className="relative flex items-center gap-2">
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center border ${poll.multi ? 'rounded' : 'rounded-full'} ${chosen ? 'border-violet-500 bg-violet-500 text-white' : 'border-muted-foreground/50'}`}>
                  {chosen && <Check className="h-3 w-3" />}
                </span>
                <span className="min-w-0 flex-1 break-words">{o.text}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{n}</span>
              </span>
              {showWho && nameOf && n > 0 && (
                <span className="relative mt-1 block pl-6 text-[11px] text-muted-foreground">{(poll.votes[o.id] ?? []).map(nameOf).join(', ')}</span>
              )}
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{totals.voters} {totals.voters === 1 ? 'vote' : 'votes'}</span>
        {nameOf && totals.voters > 0 && (
          <button type="button" onClick={() => setShowWho(v => !v)} className="underline underline-offset-2 hover:text-foreground">
            {showWho ? 'Hide who voted' : 'See who voted'}
          </button>
        )}
      </div>
    </div>
  )
}
