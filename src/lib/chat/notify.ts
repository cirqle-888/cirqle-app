import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendWebPush } from '@/lib/push/send'
import { recipientsPastUnitLines } from './unit-lines'
import { nameSeenBy } from '@/lib/names/visible-names'
import { personIconSpec, pushIconPath, roomIconSpec } from '@/lib/push/icon'
import { messageAlert, type AlertRoom } from './alert-text'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, 'public', any>

/** The chat's type and name, for an alert's title. Null when it cannot be read: the alert then reads as before. */
export async function alertRoom(admin: Admin, conversationId: string): Promise<AlertRoom | null> {
  try {
    const { data } = await admin.from('conversations').select('type, name').eq('id', conversationId).limit(1)
    return (data as AlertRoom[] | null)?.[0] ?? null
  } catch {
    return null
  }
}

/**
 * The picture for a chat's alerts: the sender in a direct message, the room's
 * tile anywhere else. Best effort — undefined (the plain app icon) on any failure.
 */
async function chatPushIcon(admin: Admin, room: AlertRoom | null, conversationId: string, senderId: string, senderCqid: string): Promise<string | undefined> {
  try {
    if (room && room.type !== 'dm') return pushIconPath(roomIconSpec(conversationId, room.type, room.name)) ?? undefined
    const { data: emp } = await admin.from('employees').select('avatar_url').eq('id', senderId).limit(1)
    const avatar = (emp as { avatar_url: string | null }[] | null)?.[0]?.avatar_url ?? null
    return pushIconPath(personIconSpec(senderCqid, avatar)) ?? undefined
  } catch {
    return undefined
  }
}

/** Device push to everyone in a conversation who wants every message, except the sender. */
export async function pushToConversation(admin: Admin, conversationId: string, senderId: string, senderCqid: string, preview: string,
  /** Someone else not to alert: the person who sent it on the sender's behalf. */
  alsoSkip?: string): Promise<void> {
  const { data } = await admin
    .from('conversation_members')
    .select('employee_id, notify_level')
    .eq('conversation_id', conversationId)
  const rows = (data ?? []) as { employee_id: string; notify_level: string | null }[]
  // Nobody is alerted about a conversation a unit line closes to them.
  const allowed = new Set(await recipientsPastUnitLines(admin, conversationId, rows.map(m => m.employee_id)))
  const recipients = rows.filter(m => m.employee_id !== senderId && m.employee_id !== alsoSkip && allowed.has(m.employee_id) && (m.notify_level ?? 'all') === 'all')
  // The sender's name for the recipients an admin lets see it; the CQID for everyone else.
  if (!recipients.length) return
  const [named, room] = await Promise.all([
    nameSeenBy(recipients.map(m => m.employee_id), senderId),
    alertRoom(admin, conversationId),
  ])
  const icon = await chatPushIcon(admin, room, conversationId, senderId, senderCqid)
  await Promise.all(recipients
    .map(m => sendWebPush(m.employee_id, {
      // The chat as the title and "Sender: message" as the body, so the alert says where it is from.
      ...messageAlert(room, named.get(m.employee_id) ?? senderCqid, preview),
      url: `/dashboard/chat?c=${conversationId}`,
      tag: `msg:${conversationId}`,
      conversationId,
      icon,
    })))
}
