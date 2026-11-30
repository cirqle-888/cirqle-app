/**
 * Pending-work reminders — what one person still has open, and the message
 * that tells them so.
 *
 * Pure: no database, no clock. The rows come from the same loader My Work
 * uses (lib/requests/my-work-load.ts) and are sorted by the same rule as its
 * Share button (lib/requests/my-work-share.ts), so a reminder can never
 * disagree with the board the person opens next.
 *
 * What counts as pending for one person:
 *   Work       — requests and planned pieces assigned to them that are To Do
 *                or Working On It: overdue, due today, and the rest.
 *   Approvals  — pending approvals addressed to them (named, or by their
 *                designation; with no one named, the admins), never their own.
 *   Chats      — items the WhatsApp listener's evening report lists as waiting
 *                on Cirqle, in chats they are responsible for.
 * Work that is with the client (Sent for Review) is not theirs to move, so it
 * is left out.
 *
 * People are named by CQID only, in every message built here.
 */
import { buildPendingSummary, shortDate, type ShareableRow, type ShareItem } from '@/lib/requests/my-work-share'

/** How a reminder reaches the person. */
export type ReminderChannel = 'notify' | 'chat'

export const CHANNEL_LABEL: Record<ReminderChannel, string> = {
  notify: 'Notification',
  chat: 'Chat message',
}

export interface ApprovalWaiting {
  id: string
  title: string
  /** The India day (YYYY-MM-DD) it was asked. */
  since: string
}

export interface ChatItemWaiting {
  id: string
  /** The chat as Cirqle names it: the client, or the group's own name. */
  chat: string
  text: string
  /** Whole days it has been open. */
  days: number
}

export interface PendingCounts {
  overdue: number
  dueToday: number
  /** Every piece of work still to do, the two above included. */
  open: number
  approvals: number
  chats: number
  /** open + approvals + chats. */
  total: number
}

export interface PersonPending {
  employeeId: string
  cqid: string
  /** Today, ISO (YYYY-MM-DD), the day "overdue" was judged against. */
  today: string
  overdue: ShareItem[]
  dueToday: ShareItem[]
  /** Due later, or undated. */
  later: ShareItem[]
  approvals: ApprovalWaiting[]
  chats: ChatItemWaiting[]
  counts: PendingCounts
}

export function summarisePending(input: {
  employeeId: string
  cqid: string
  today: string
  rows: readonly ShareableRow[]
  approvals?: readonly ApprovalWaiting[]
  chats?: readonly ChatItemWaiting[]
}): PersonPending {
  const { pending } = buildPendingSummary(input.cqid, input.rows, input.today)
  const overdue = pending.filter(i => i.overdue)
  const dueToday = pending.filter(i => !i.overdue && i.due === input.today)
  const later = pending.filter(i => !i.overdue && i.due !== input.today)
  const approvals = [...(input.approvals ?? [])].sort((a, b) => a.since.localeCompare(b.since))
  const chats = [...(input.chats ?? [])].sort((a, b) => b.days - a.days)
  return {
    employeeId: input.employeeId, cqid: input.cqid, today: input.today,
    overdue, dueToday, later, approvals, chats,
    counts: {
      overdue: overdue.length, dueToday: dueToday.length, open: pending.length,
      approvals: approvals.length, chats: chats.length,
      total: pending.length + approvals.length + chats.length,
    },
  }
}

export const hasPending = (p: Pick<PersonPending, 'counts'>): boolean => p.counts.total > 0

/** Something that cannot wait for another day: late or due work, or someone waiting on their answer. */
export const needsAttentionToday = (p: Pick<PersonPending, 'counts'>): boolean =>
  p.counts.overdue + p.counts.dueToday + p.counts.approvals + p.counts.chats > 0

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "3 overdue · 1 due today · 6 open in all · 2 approvals · 1 client chat". */
export function pendingHeadline(c: PendingCounts): string {
  if (c.total === 0) return 'Nothing pending'
  const parts: string[] = []
  if (c.overdue) parts.push(`${c.overdue} overdue`)
  if (c.dueToday) parts.push(`${c.dueToday} due today`)
  if (c.open) parts.push(c.overdue || c.dueToday ? `${c.open} open in all` : `${c.open} open`)
  if (c.approvals) parts.push(plural(c.approvals, 'approval'))
  if (c.chats) parts.push(plural(c.chats, 'client chat item'))
  return parts.join(' · ')
}

// ── Who an approval or a chat item is waiting on ─────────────────────────────

export interface TeamMember {
  id: string
  cqid: string
  designationId: string | null
  isAdmin: boolean
}

export interface PendingApprovalRow {
  id: string
  title: string | null
  requested_by: string | null
  approver_employee_id: string | null
  approver_designation_id: string | null
  created_at: string
}

/**
 * The people a pending approval is waiting on. The same rule the approval's
 * own notification uses (lib/approvals/actions.ts, eligibleApproverIds): the
 * named person, else everyone with the named designation, else the admins.
 * Never the person who asked.
 */
export function approvalRecipients(row: PendingApprovalRow, team: readonly TeamMember[]): string[] {
  const ids = row.approver_employee_id
    ? team.filter(m => m.id === row.approver_employee_id).map(m => m.id)
    : row.approver_designation_id
      ? team.filter(m => m.designationId === row.approver_designation_id).map(m => m.id)
      : team.filter(m => m.isAdmin).map(m => m.id)
  return ids.filter(id => id !== row.requested_by)
}

/**
 * The people a WhatsApp chat's open items fall to, given who the listener
 * would alert (chatAlertTargets): those people, and with nobody set (or nobody
 * still active), the admins. Only people on `team` are returned.
 */
export function chatRecipients(alertTargets: readonly string[], team: readonly TeamMember[]): string[] {
  const active = new Set(team.map(m => m.id))
  const named = alertTargets.filter(id => active.has(id))
  return named.length ? named : team.filter(m => m.isAdmin).map(m => m.id)
}

// ── The message ──────────────────────────────────────────────────────────────

/** Longest list one section of a message carries before "+ N more". */
export const SECTION_LIMIT = 8
/** Longest note an admin can add on top. */
export const NOTE_LIMIT = 300

export const cleanNote = (note: string | null | undefined): string =>
  (note ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_LIMIT)

function dueText(i: ShareItem, today: string): string {
  if (!i.due) return ''
  if (i.overdue) return `overdue since ${shortDate(i.due)}`
  if (i.due === today) return 'due today'
  return `due ${shortDate(i.due)}`
}

const workLine = (i: ShareItem, today: string): string => {
  const meta = [i.client, dueText(i, today), i.ref].filter(Boolean).join(' · ')
  return `${i.overdue ? '🔴' : '•'} ${i.title}${meta ? ` — ${meta}` : ''}`
}

const waited = (days: number) => (days === 0 ? 'since today' : `${plural(days, 'day')} waiting`)

export interface ReminderTextOptions {
  /** 'whatsapp' marks headings *bold*; 'plain' leaves them bare (Cirqle chat shows the stars as typed). */
  style?: 'plain' | 'whatsapp'
  /** A line from whoever sends it, shown under the counts. */
  note?: string | null
  /** Where My Work opens, as a full address. Left out when empty. */
  link?: string | null
}

/**
 * The full reminder: counts, then each list. Used for the chat message, the
 * WhatsApp link and the preview an admin reads before sending.
 */
export function reminderText(p: PersonPending, o: ReminderTextOptions = {}): string {
  const b = (s: string) => (o.style === 'whatsapp' ? `*${s}*` : s)
  const out: string[] = [`${b(`Pending work for ${p.cqid}`)} (${shortDate(p.today)})`]
  const note = cleanNote(o.note)
  if (!hasPending(p)) {
    if (note) out.push('', note)
    out.push('', 'Nothing pending. All caught up. ✅')
    return out.join('\n')
  }
  out.push(pendingHeadline(p.counts))
  if (note) out.push('', note)

  const section = (heading: string, lines: string[]) => {
    if (!lines.length) return
    const shown = lines.slice(0, SECTION_LIMIT)
    out.push('', b(`${heading} (${lines.length})`), ...shown)
    if (lines.length > shown.length) out.push(`+ ${lines.length - shown.length} more`)
  }
  section('Overdue', p.overdue.map(i => workLine(i, p.today)))
  section('Due today', p.dueToday.map(i => workLine(i, p.today)))
  section('Coming up', p.later.map(i => workLine(i, p.today)))
  section('Approvals waiting for your answer', p.approvals.map(a => `• ${a.title} — asked ${shortDate(a.since)}`))
  section('Client WhatsApp chats waiting on Cirqle', p.chats.map(c => `• ${c.chat}: ${c.text} — ${waited(c.days)}`))

  const link = (o.link ?? '').trim()
  if (link) out.push('', `Open My Work: ${link}`)
  return out.join('\n')
}

/** Longest one line of a bell or phone notification runs before it is cut. */
const NOTIFICATION_LINE = 90
const clip = (line: string) => (line.length > NOTIFICATION_LINE ? `${line.slice(0, NOTIFICATION_LINE - 1)}…` : line)

/**
 * The short form for the bell and the phone: counts in the title, the most
 * urgent three lines in the body (each cut to fit), then how many more.
 */
export function reminderNotification(p: PersonPending, note?: string | null): { title: string; message: string } {
  const title = hasPending(p) ? `Pending work: ${pendingHeadline(p.counts)}` : 'Pending work: nothing pending'
  const lines = [
    ...p.overdue.map(i => workLine(i, p.today)),
    ...p.dueToday.map(i => workLine(i, p.today)),
    ...p.approvals.map(a => `• Approval: ${a.title}`),
    ...p.chats.map(c => `• ${c.chat}: ${c.text}`),
    ...p.later.map(i => workLine(i, p.today)),
  ]
  const shown = lines.slice(0, 3).map(clip)
  const more = lines.length - shown.length
  return { title, message: [cleanNote(note), ...shown, more > 0 ? `+ ${more} more in My Work` : ''].filter(Boolean).join('\n') }
}

// ── Who has already been reminded ────────────────────────────────────────────

export interface LastReminder { at: string; channel: ReminderChannel }

/** The latest reminder per person, from sends in any order. */
export function latestReminders(sends: readonly { employeeId: string; at: string; channel: ReminderChannel }[]): Map<string, LastReminder> {
  const out = new Map<string, LastReminder>()
  for (const s of sends) {
    const have = out.get(s.employeeId)
    if (!have || s.at > have.at) out.set(s.employeeId, { at: s.at, channel: s.channel })
  }
  return out
}

/** The instant an India day (YYYY-MM-DD) begins, as an ISO timestamp. */
export const indiaDayStart = (day: string): string => new Date(`${day}T00:00:00+05:30`).toISOString()

/** Is this India day a Sunday? The automatic reminder rests then. */
export const isSunday = (day: string): boolean => new Date(`${day}T00:00:00Z`).getUTCDay() === 0
