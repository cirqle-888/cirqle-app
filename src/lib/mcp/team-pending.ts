/* eslint-disable @typescript-eslint/no-explicit-any -- rows from the untyped Supabase admin client; each is narrowed before it leaves this file. */
/**
 * Cirqle MCP: pending work for each person, by CQID, and the reminders that
 * tell them. Both are thin wrappers over My Work → Reminders (lib/reminders):
 * the same lists, counts, message and channels. So what Claude reports or
 * sends can never disagree with the board the person opens next.
 *
 * Adds two things the Reminders page has no need for:
 *   · open requests nobody is assigned to, for the owner's brief;
 *   · a sender for chat messages. The app uses whoever is signed in. Here it
 *     is the admin who connected Claude (OAuth), or, on the shared token, the
 *     admin named by from_cqid.
 *
 * People are shown by CQID only, never by name (see check-name-privacy).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  hasPending, indiaDayStart, pendingHeadline, reminderText, NOTE_LIMIT,
  type LastReminder, type PersonPending, type ReminderChannel, type TeamMember,
} from '@/lib/reminders/pending'
import { loadActiveTeam, loadRemindersSince, loadTeamPending } from '@/lib/reminders/pending-load'
import { MY_WORK_PATH, sendReminder, type SendOutcome } from '@/lib/reminders/send'
import { reminderDeps } from '@/lib/reminders/send-run'
import { findOrCreateDm } from '@/lib/chat/direct'
import { logActivity } from '@/lib/activity/log'
import { shortDate } from '@/lib/requests/my-work-share'
import { OPEN_REQUEST_STATUSES } from './ops-actions'

type Admin = SupabaseClient<any, 'public', any>

export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.cirqle.work').replace(/\/$/, '')
/** Most people one send_pending_reminders call reaches: the run must finish inside the route's 60 s. */
export const MAX_REMINDERS_PER_CALL = 40
/** Sends at once: each waits (briefly) on the push services. */
const BATCH = 5

const norm = (cqid: string) => cqid.trim().toUpperCase()

/** The people asked for, in team order, and any CQID that is not an active employee. */
export function pickPeople(team: readonly TeamMember[], cqids?: readonly string[] | null): { people: TeamMember[]; unknown: string[] } {
  if (!cqids?.length) return { people: [...team], unknown: [] }
  const wanted = new Set(cqids.map(norm).filter(Boolean))
  const people = team.filter(m => wanted.has(norm(m.cqid)))
  const found = new Set(people.map(m => norm(m.cqid)))
  return { people, unknown: [...wanted].filter(c => !found.has(c)) }
}

/**
 * Who a chat reminder comes from. With an OAuth token that is the admin who
 * connected Claude, always: one admin cannot send as another. On the shared
 * token there is no person, so from_cqid names the admin.
 */
export function resolveSender(
  team: readonly TeamMember[],
  o: { callerId: string | null; fromCqid?: string | null },
): { ok: true; sender: TeamMember } | { ok: false; error: string } {
  const from = o.fromCqid?.trim() ? norm(o.fromCqid) : null
  let sender: TeamMember | undefined
  if (o.callerId) {
    sender = team.find(m => m.id === o.callerId)
    if (!sender) return { ok: false, error: 'The account Claude is connected with is not an active employee.' }
    if (from && from !== norm(sender.cqid)) {
      return { ok: false, error: `Claude is connected as ${sender.cqid}, so chat reminders come from ${sender.cqid}. Leave out from_cqid.` }
    }
  } else {
    if (!from) return { ok: false, error: 'A chat message needs a sender: pass from_cqid, the CQID of the admin it comes from. Or use channel "notify".' }
    sender = team.find(m => norm(m.cqid) === from)
    if (!sender) return { ok: false, error: `No active employee with CQID ${from}.` }
  }
  if (!sender.isAdmin) return { ok: false, error: `${sender.cqid} is not an admin, so reminders cannot be sent from this account.` }
  return { ok: true, sender }
}

export type SkipReason = 'nothing pending' | 'already reminded today' | 'the sender' | 'not an active employee'

/**
 * Who gets a reminder this run, and why the rest do not. Nothing-pending is
 * never messaged; anyone already reminded today (either channel, from the app
 * or from here) is skipped unless `resend` is set; a chat sender is not sent
 * their own list.
 */
export function planReminders(input: {
  people: readonly PersonPending[]
  unknown?: readonly string[]
  reminded: ReadonlyMap<string, LastReminder>
  senderId: string | null
  resend: boolean
}): { send: PersonPending[]; skipped: { cqid: string; reason: SkipReason }[] } {
  const skipped: { cqid: string; reason: SkipReason }[] = (input.unknown ?? []).map(cqid => ({ cqid, reason: 'not an active employee' }))
  const send: PersonPending[] = []
  for (const p of input.people) {
    if (!hasPending(p)) skipped.push({ cqid: p.cqid, reason: 'nothing pending' })
    else if (input.senderId && p.employeeId === input.senderId) skipped.push({ cqid: p.cqid, reason: 'the sender' })
    else if (!input.resend && input.reminded.has(p.employeeId)) skipped.push({ cqid: p.cqid, reason: 'already reminded today' })
    else send.push(p)
  }
  return { send, skipped }
}

// ── Open requests nobody is assigned to ─────────────────────────────────────

export interface UnassignedRequest {
  ref: string
  title: string
  client: string | null
  due: string | null
  status: string
}

const refOf = (n: number | null) => `REQ-${String(n ?? 0).padStart(4, '0')}`

export async function loadUnassignedRequests(admin: Admin): Promise<UnassignedRequest[]> {
  const { data, error } = await admin.from('task_requests')
    .select('ref_no, title, status, due_date, client:clients(name)')
    .is('assigned_employee_id', null).is('promoted_task_id', null).is('archived_at', null)
    .in('status', OPEN_REQUEST_STATUSES)
    .order('due_date', { ascending: true, nullsFirst: false })
    .limit(200)
  if (error) throw new Error(`Could not load unassigned requests: ${error.message}`)
  return ((data ?? []) as any[]).map(r => {
    const c = Array.isArray(r.client) ? r.client[0] : r.client
    return { ref: refOf(r.ref_no), title: (r.title || '').trim() || 'Untitled', client: c?.name ?? null, due: r.due_date ?? null, status: r.status }
  })
}

// ── What team_pending returns ────────────────────────────────────────────────

const itemLine = (i: { title: string; client: string | null; ref: string | null }) =>
  `${i.ref ? `${i.ref} ` : ''}${i.title}${i.client ? ` · ${i.client}` : ''}`

/** One person, for the structured result: counts, the lists, and the message the app would send them. */
export function personView(p: PersonPending, reminded: LastReminder | undefined) {
  return {
    cqid: p.cqid,
    headline: pendingHeadline(p.counts),
    counts: p.counts,
    overdue: p.overdue,
    due_today: p.dueToday,
    coming_up: p.later,
    approvals: p.approvals,
    client_chats: p.chats,
    reminded_today: reminded ? { at: reminded.at, channel: reminded.channel } : null,
    message: reminderText(p, { style: 'plain', link: `${APP_URL}${MY_WORK_PATH}` }),
  }
}

/** The whole team in one block to share as it is: busiest first, late and today's work named. */
export function teamSummaryText(today: string, people: readonly PersonPending[], unassigned: readonly UnassignedRequest[]): string {
  const busy = people.filter(hasPending)
    .sort((a, b) => b.counts.overdue - a.counts.overdue || b.counts.total - a.counts.total || a.cqid.localeCompare(b.cqid))
  if (!busy.length && !unassigned.length) return `Team pending · ${shortDate(today)}\nNobody has pending work.`
  const out = [`Team pending · ${shortDate(today)}`]
  for (const p of busy) {
    out.push('', `${p.cqid}: ${pendingHeadline(p.counts)}`)
    for (const i of [...p.overdue, ...p.dueToday].slice(0, 6)) out.push(`${i.overdue ? '🔴' : '•'} ${itemLine(i)}`)
  }
  if (unassigned.length) {
    out.push('', `Not assigned to anyone (${unassigned.length}):`)
    for (const r of unassigned.slice(0, 8)) out.push(`• ${itemLine(r)}${r.due ? ` · due ${shortDate(r.due)}` : ''}`)
    if (unassigned.length > 8) out.push(`+ ${unassigned.length - 8} more`)
  }
  return out.join('\n')
}

export async function loadTeamPendingView(admin: Admin, o: { today: string; cqid?: string | null }) {
  const team = await loadActiveTeam(admin)
  const { people, unknown } = pickPeople(team, o.cqid ? [o.cqid] : null)
  if (o.cqid && !people.length) return { ok: false as const, error: `No active employee with CQID ${unknown[0] ?? o.cqid}.` }
  const [pending, reminded, unassigned] = await Promise.all([
    loadTeamPending(admin, team, people, o.today),
    loadRemindersSince(admin, indiaDayStart(o.today)),
    o.cqid ? Promise.resolve([] as UnassignedRequest[]) : loadUnassignedRequests(admin),
  ])
  const shareText = teamSummaryText(o.today, pending, unassigned)
  return {
    ok: true as const,
    text: shareText,
    data: {
      today: o.today,
      people: pending.filter(p => o.cqid || hasPending(p)).map(p => personView(p, reminded.get(p.employeeId))),
      nothing_pending: o.cqid ? [] : pending.filter(p => !hasPending(p)).map(p => p.cqid),
      unassigned,
      share_text: shareText,
    },
  }
}

// ── send_pending_reminders ───────────────────────────────────────────────────

export interface ReminderRun {
  channel: ReminderChannel
  sender: string | null
  sent: { cqid: string; headline: string }[]
  skipped: { cqid: string; reason: string }[]
  failed: { cqid: string; error: string }[]
}

export async function sendRemindersFromMcp(admin: Admin, o: {
  today: string
  channel: ReminderChannel
  cqids?: string[] | null
  note?: string | null
  resend?: boolean
  callerId: string | null
  fromCqid?: string | null
}): Promise<{ ok: true; run: ReminderRun } | { ok: false; error: string }> {
  const team = await loadActiveTeam(admin)
  let sender: TeamMember | null = null
  if (o.channel === 'chat') {
    const s = resolveSender(team, { callerId: o.callerId, fromCqid: o.fromCqid })
    if (!s.ok) return s
    sender = s.sender
  }
  const { people, unknown } = pickPeople(team, o.cqids)
  if (!people.length) return { ok: false, error: unknown.length ? `No active employee with CQID ${unknown.join(', ')}.` : 'Nobody to remind.' }

  const [pending, reminded] = await Promise.all([
    loadTeamPending(admin, team, people, o.today),
    loadRemindersSince(admin, indiaDayStart(o.today)),
  ])
  const plan = planReminders({ people: pending, unknown, reminded, senderId: sender?.id ?? null, resend: !!o.resend })
  const run: ReminderRun = { channel: o.channel, sender: sender?.cqid ?? null, sent: [], skipped: [...plan.skipped], failed: [] }
  if (plan.send.length > MAX_REMINDERS_PER_CALL) {
    return { ok: false, error: `${plan.send.length} people to remind; one call sends at most ${MAX_REMINDERS_PER_CALL}. Pass cqids to send in parts.` }
  }

  const deps = reminderDeps(admin, {
    // The sender is an admin, and the chat lets an admin message anyone (canChat).
    openDm: async other => {
      const dm = await findOrCreateDm(admin, sender!.id, other)
      return dm.ok ? { ok: true, conversationId: dm.data.id } : { ok: false, error: dm.error }
    },
  })
  const note = (o.note ?? '').slice(0, NOTE_LIMIT)
  // Logged like a send from the Reminders page, when there is a person to log it against.
  const actorId = sender?.id ?? o.callerId
  for (let i = 0; i < plan.send.length; i += BATCH) {
    const batch = plan.send.slice(i, i + BATCH)
    const outcomes = await Promise.all(batch.map(p =>
      sendReminder(p, {
        channel: o.channel, note, appUrl: APP_URL,
        sender: sender ? { employeeId: sender.id, cqid: sender.cqid } : null,
      }, deps).catch((e): SendOutcome => ({ result: 'failed', error: e instanceof Error ? e.message : 'could not send' }))))
    outcomes.forEach((r, n) => {
      const cqid = batch[n].cqid
      if (r.result === 'sent') {
        run.sent.push({ cqid, headline: r.headline })
        if (actorId) {
          void logActivity({
            actorId, entityType: 'employee', entityId: batch[n].employeeId, action: 'reminded',
            detail: { label: `${cqid} · pending work · ${o.channel === 'chat' ? 'chat message' : 'notification'} · from Claude` },
          })
        }
      }
      else if (r.result === 'skipped') run.skipped.push({ cqid, reason: r.reason === 'nothing-pending' ? 'nothing pending' : 'already reminded today' })
      else run.failed.push({ cqid, error: r.error })
    })
  }
  return { ok: true, run }
}

/** "Sent 3 chat messages from CQ001: CQ004 (2 overdue · 5 open in all), … Skipped: …" */
export function runSummary(r: ReminderRun): string {
  const what = r.channel === 'chat' ? `chat message${r.sent.length === 1 ? '' : 's'}${r.sender ? ` from ${r.sender}` : ''}` : `notification${r.sent.length === 1 ? '' : 's'}`
  const parts = [`Sent ${r.sent.length} ${what}${r.sent.length ? `: ${r.sent.map(s => `${s.cqid} (${s.headline})`).join(', ')}` : ''}.`]
  if (r.skipped.length) parts.push(`Skipped: ${r.skipped.map(s => `${s.cqid} (${s.reason})`).join(', ')}.`)
  if (r.failed.length) parts.push(`Failed: ${r.failed.map(f => `${f.cqid} (${f.error})`).join(', ')}.`)
  return parts.join(' ')
}
