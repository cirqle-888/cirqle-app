import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendWebPush } from '@/lib/push/send'
import { requireConversationOpen } from './guards'
import { recipientsPastUnitLines } from './unit-lines'
import { reminderBody, reminderPush } from './reminder-text'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, 'public', any>

let lastRun = 0

/**
 * Post every reminder whose time has come, and ring every member's devices.
 *
 * Like scheduled messages (./scheduled.ts) this runs whenever anyone's chat
 * list refreshes, and every minute from /api/cron/tick when pg_cron is set up.
 * Each row is claimed with a conditional update, so two refreshes at once
 * never post the same reminder twice.
 */
export async function deliverDueReminders(admin: Admin, opts?: { force?: boolean }): Promise<number> {
  const now = Date.now()
  if (!opts?.force && now - lastRun < 20_000) return 0
  lastRun = now
  const { data: due, error } = await admin
    .from('chat_reminders')
    .select('id')
    .lte('remind_at', new Date(now).toISOString()).is('delivered_at', null).is('cancelled_at', null)
    .order('remind_at', { ascending: true })
    .limit(20)
  if (error || !due?.length) return 0
  let sent = 0
  for (const { id } of due as { id: string }[]) if (await deliverReminder(admin, id)) sent++
  return sent
}

/** Post one reminder now (its time has come, or it was set for "now"). True when this call posted it. */
export async function deliverReminder(admin: Admin, id: string): Promise<boolean> {
  const nowIso = new Date().toISOString()
  const { data: row } = await admin
    .from('chat_reminders')
    .update({ delivered_at: nowIso })
    .eq('id', id).is('delivered_at', null).is('cancelled_at', null)
    .select('id, conversation_id, created_by, title, note, remind_at, ring, creator:created_by(cqid)')
    .maybeSingle()
  if (!row) return false // someone else claimed it, or it was cancelled

  const fail = (reason: string) => admin.from('chat_reminders').update({ error: reason }).eq('id', id)
  const live = await requireConversationOpen(row.conversation_id, row.created_by, admin)
  if (!live.ok) { await fail(live.error); return false }

  const creator = Array.isArray(row.creator) ? row.creator[0] : row.creator
  const byCqid = (creator as { cqid?: string } | null)?.cqid ?? null
  const { data: msg, error: insErr } = await admin
    .from('messages')
    .insert({
      conversation_id: row.conversation_id,
      sender_id: row.created_by,
      body: reminderBody(row.title, row.note),
      kind: 'text',
      metadata: { reminder: { id: row.id, title: row.title, note: row.note, remindAt: row.remind_at, ring: row.ring !== false, byCqid } },
    })
    .select('id')
    .single()
  if (insErr || !msg) { await fail(insErr?.message ?? 'Could not post the reminder.'); return false }
  await admin.from('chat_reminders').update({ delivered_message_id: msg.id }).eq('id', id)

  // Everyone in the room, the person who set it included: a reminder is for the whole room.
  const [{ data: members }, { data: conv }] = await Promise.all([
    admin.from('conversation_members').select('employee_id').eq('conversation_id', row.conversation_id),
    admin.from('conversations').select('name, type').eq('id', row.conversation_id).maybeSingle(),
  ])
  const ids = ((members ?? []) as { employee_id: string }[]).map(m => m.employee_id)
  const allowed = new Set(await recipientsPastUnitLines(admin, row.conversation_id, ids))
  // A direct chat's stored name carries the other person's name: never on a lock screen.
  const c = conv as { name?: string | null; type?: string } | null
  const room = c && c.type !== 'dm' && c.name && !c.name.includes('||') ? c.name : null
  const push = reminderPush(row.title, room)
  await Promise.all(ids.filter(e => allowed.has(e)).map(e => sendWebPush(e, {
    ...push,
    url: `/dashboard/chat?c=${row.conversation_id}`,
    tag: `reminder:${row.id}`,
    kind: row.ring === false ? 'alert' : 'reminder',
  }))).catch(() => {})
  return true
}
