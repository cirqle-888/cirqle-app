/**
 * Pending-work reminders — the part that reads the database.
 * The rules and the message are in pending.ts.
 *
 *   loadPendingForEmployee   one person's pending work, grouped and counted.
 *   loadTeamPending          the same for a list of people, with the shared
 *                            lookups (approvals, WhatsApp reports) read once.
 *
 * Work comes from loadMyWork, the loader behind the My Work board, so the
 * counts here are the counts on that person's board. Every other source is
 * optional: a table that is not there yet reads as "nothing waiting".
 */
import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadMyWork } from '@/lib/requests/my-work-load'
import { todayISO, toISODate } from '@/lib/utils/local-date'
import { REPORT_TABLE, chatAlertTargets, latestReports, pendingLines } from '@/lib/whatsapp-listener/insights'
import { chatTitle, departmentMembers, loadListenerContext } from '@/lib/whatsapp-listener/insights-run'
import {
  approvalRecipients, chatRecipients, latestReminders, summarisePending,
  type ApprovalWaiting, type ChatItemWaiting, type LastReminder, type PendingApprovalRow, type PersonPending,
  type ReminderChannel, type TeamMember,
} from './pending'

/** Notification type and chat-message marker of a reminder: how a past send is found again. */
export const REMINDER_TYPE = 'pending_reminder'

/** Everyone active, by CQID. Never a name: the app identifies people by CQID only. */
export async function loadActiveTeam(admin: SupabaseClient): Promise<TeamMember[]> {
  const { data } = await admin
    .from('employees')
    .select('id, cqid, is_archived, designation_id, designation:designation_id(is_admin)')
    .eq('is_active', true)
    .order('cqid')
  type Row = {
    id: string; cqid: string | null; is_archived: boolean | null; designation_id: string | null
    designation: { is_admin: boolean | null } | { is_admin: boolean | null }[] | null
  }
  return ((data ?? []) as unknown as Row[])
    .filter(e => e.is_archived !== true && !!e.cqid)
    .map(e => {
      const d = Array.isArray(e.designation) ? e.designation[0] : e.designation
      return { id: e.id, cqid: e.cqid as string, designationId: e.designation_id, isAdmin: d?.is_admin === true }
    })
}

/** What is waiting on each person apart from their own board, read once for everyone. */
export interface SharedPending {
  approvals: Map<string, ApprovalWaiting[]>
  chats: Map<string, ChatItemWaiting[]>
}

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

async function loadApprovalsWaiting(admin: SupabaseClient, team: readonly TeamMember[]): Promise<Map<string, ApprovalWaiting[]>> {
  const out = new Map<string, ApprovalWaiting[]>()
  try {
    const { data, error } = await admin.from('approvals')
      .select('id, title, requested_by, approver_employee_id, approver_designation_id, created_at')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(500)
    if (error) return out
    for (const row of (data ?? []) as PendingApprovalRow[]) {
      const waiting: ApprovalWaiting = {
        id: row.id,
        title: (row.title || 'Approval').trim(),
        since: toISODate(new Date(row.created_at)),
      }
      for (const id of approvalRecipients(row, team)) push(out, id, waiting)
    }
  } catch { /* approvals not migrated */ }
  return out
}

/** How far back a chat's newest report may be and still count as its current list. */
const REPORT_DAYS = 45

async function loadChatItemsWaiting(admin: SupabaseClient, team: readonly TeamMember[], today: string): Promise<Map<string, ChatItemWaiting[]>> {
  const out = new Map<string, ChatItemWaiting[]>()
  try {
    const ctx = await loadListenerContext(admin)
    const ids = [...ctx.groups.keys()]
    if (!ids.length) return out
    const since = new Date(Date.parse(`${today}T00:00:00Z`) - REPORT_DAYS * 86_400_000).toISOString().slice(0, 10)
    const { data, error } = await admin.from(REPORT_TABLE)
      .select('chat_id, report_day, items')
      .in('chat_id', ids).gte('report_day', since)
      .order('report_day', { ascending: false }).limit(2000)
    if (error) return out
    const latest = latestReports((data ?? []) as { chat_id: string; report_day: string; items: unknown }[])
    const lines = pendingLines(latest, today).filter(l => l.waitingOn === 'cirqle')
    if (!lines.length) return out
    const members = await departmentMembers(admin)
    for (const l of lines) {
      const item: ChatItemWaiting = { id: `${l.chatId}:${l.id}`, chat: chatTitle(ctx, l.chatId), text: l.text, days: l.days }
      for (const id of chatRecipients(chatAlertTargets(ctx.access[l.chatId], members), team)) push(out, id, item)
    }
  } catch { /* listener reports not migrated */ }
  return out
}

export async function loadSharedPending(admin: SupabaseClient, team: readonly TeamMember[], today: string): Promise<SharedPending> {
  const [approvals, chats] = await Promise.all([
    loadApprovalsWaiting(admin, team),
    loadChatItemsWaiting(admin, team, today),
  ])
  return { approvals, chats }
}

async function pendingOf(admin: SupabaseClient, member: TeamMember, shared: SharedPending, today: string): Promise<PersonPending> {
  const rows = await loadMyWork(admin, member.id).catch(() => [])
  return summarisePending({
    employeeId: member.id, cqid: member.cqid, today, rows,
    approvals: shared.approvals.get(member.id), chats: shared.chats.get(member.id),
  })
}

/**
 * Pending work for each of `people`. `team` is everyone active: an approval
 * or a chat item is routed against the whole company even when only a few
 * people are asked about.
 */
export async function loadTeamPending(
  admin: SupabaseClient,
  team: readonly TeamMember[],
  people: readonly TeamMember[] = team,
  today: string = todayISO(),
): Promise<PersonPending[]> {
  const shared = await loadSharedPending(admin, team, today)
  return Promise.all(people.map(m => pendingOf(admin, m, shared, today)))
}

/** One person's pending work, grouped and counted. Null when they are not an active employee. */
export async function loadPendingForEmployee(
  admin: SupabaseClient,
  employeeId: string,
  today: string = todayISO(),
): Promise<PersonPending | null> {
  const team = await loadActiveTeam(admin)
  const member = team.find(m => m.id === employeeId)
  if (!member) return null
  const [one] = await loadTeamPending(admin, team, [member], today)
  return one ?? null
}

/** The latest reminder each person has had since `sinceIso`, over either channel. */
export async function loadRemindersSince(admin: SupabaseClient, sinceIso: string): Promise<Map<string, LastReminder>> {
  const sends: { employeeId: string; at: string; channel: ReminderChannel }[] = []
  const [bell, chat] = await Promise.all([
    admin.from('notifications').select('employee_id, created_at')
      .eq('type', REMINDER_TYPE).gte('created_at', sinceIso).limit(2000)
      .then(r => r, () => ({ data: null })),
    admin.from('messages').select('created_at, metadata')
      .is('sender_id', null).contains('metadata', { source: REMINDER_TYPE }).gte('created_at', sinceIso).limit(2000)
      .then(r => r, () => ({ data: null })),
  ])
  for (const r of (bell.data ?? []) as { employee_id: string | null; created_at: string }[]) {
    if (r.employee_id) sends.push({ employeeId: r.employee_id, at: r.created_at, channel: 'notify' })
  }
  for (const r of (chat.data ?? []) as { created_at: string; metadata: { to?: unknown } | null }[]) {
    const to = r.metadata?.to
    if (typeof to === 'string' && to) sends.push({ employeeId: to, at: r.created_at, channel: 'chat' })
  }
  return latestReminders(sends)
}
