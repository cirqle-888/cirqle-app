import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendWebPush } from '@/lib/push/send'
import { laterPostRefusal } from './guards'
import { createNotification } from '@/lib/notifications/create'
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
    .select('id, conversation_id, created_by, title, note, remind_at, ring, message_id, recipient_ids, creator:created_by(cqid)')
    .maybeSingle()
  if (!row) return false // someone else claimed it, or it was cancelled
  const recipientIds: string[] = Array.isArray(row.recipient_ids) ? (row.recipient_ids as string[]) : []
  const aboutId: string | null = typeof row.message_id === 'string' ? row.message_id : null

  // Recorded, and the person who set it is told: it used to vanish without a word.
  const fail = async (reason: string) => {
    await admin.from('chat_reminders').update({ error: reason }).eq('id', id)
    await createNotification({
      employeeId: row.created_by, type: 'chat_schedule_failed', kind: 'alert',
      title: `Reminder not posted: ${row.title}`, message: reason,
      link: `/dashboard/chat?c=${row.conversation_id}`, sourceKey: `chat_schedule_failed:${id}`,
    })
  }
  // The same checks as a scheduled message: it goes out under the creator's name.
  const refusal = await laterPostRefusal(admin, row.conversation_id, row.created_by)
  if (refusal) { await fail(refusal); return false }

  const creator = Array.isArray(row.creator) ? row.creator[0] : row.creator
  const byCqid = (creator as { cqid?: string } | null)?.cqid ?? null
  // Who it is for (CQIDs, never names) and the message it is about, quoted like a reply.
  const [{ data: people }, { data: about }] = await Promise.all([
    recipientIds.length ? admin.from('employees').select('id, cqid').in('id', recipientIds) : Promise.resolve({ data: [] as { id: string; cqid: string | null }[] }),
    aboutId ? admin.from('messages').select('id, sender_id, body, kind, deleted_at, attachments:message_attachments(file_name), sender:sender_id(cqid)').eq('id', aboutId).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const forCqids = ((people ?? []) as { id: string; cqid: string | null }[]).map(p => p.cqid).filter((c): c is string => !!c)
  let replyTo: Record<string, unknown> | null = null
  if (about && typeof about === 'object') {
    const a = about as { id: string; sender_id: string | null; body: string | null; kind: string | null; deleted_at: string | null; attachments?: { file_name: string }[] | null; sender?: { cqid?: string } | { cqid?: string }[] | null }
    const sender = Array.isArray(a.sender) ? a.sender[0] : a.sender
    const kind = a.kind ?? 'text'
    const preview = a.deleted_at ? '' : kind === 'text' ? (a.body ?? '').slice(0, 90) : (a.attachments?.[0]?.file_name ?? kind)
    replyTo = { messageId: a.id, senderId: a.sender_id, senderName: '', senderCqid: sender?.cqid ?? '', kind: a.deleted_at ? 'text' : (kind === 'text' && a.attachments?.length ? 'file' : kind), preview }
  }
  const { data: msg, error: insErr } = await admin
    .from('messages')
    .insert({
      conversation_id: row.conversation_id,
      sender_id: row.created_by,
      body: reminderBody(row.title, row.note, forCqids),
      kind: 'text',
      metadata: {
        reminder: { id: row.id, title: row.title, note: row.note, remindAt: row.remind_at, ring: row.ring !== false, byCqid, forCqids, messageId: aboutId },
        ...(replyTo ? { replyTo } : {}),
      },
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
  // Set for particular people: only their devices ring; the room still sees the post.
  const memberIds = ((members ?? []) as { employee_id: string }[]).map(m => m.employee_id)
  const ids = recipientIds.length ? memberIds.filter(id => recipientIds.includes(id)) : memberIds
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
