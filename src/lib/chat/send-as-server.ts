import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import { isSameSendAs, sendAsRefusal, type OnBehalf, type SendAsOwner } from './send-as'

type Admin = ReturnType<typeof createAdminClient>

/** Before the migration (20261215100000) the tables are not there: behave as if nobody allowed anyone. */
const tableMissing = (error: { code?: string } | null | undefined): boolean =>
  !!error && ['42P01', 'PGRST204', 'PGRST205'].includes(error.code ?? '')

/**
 * May `delegateId` send in this chat as `ownerId`? Checked on every send, so
 * taking the permission back works at once — also for a message that was
 * written with no connection and is only now leaving the device.
 */
export async function resolveSendAs(
  admin: Admin,
  delegateId: string,
  ownerId: string,
  members: readonly { employeeId: string; cqid: string }[],
  urgent = false,
): Promise<{ ok: true; owner: SendAsOwner } | { ok: false; error: string }> {
  const [grant, person] = await Promise.all([
    admin.from('chat_send_as_grants').select('owner_id').eq('owner_id', ownerId).eq('delegate_id', delegateId).maybeSingle(),
    admin.from('employees').select('id, cqid, is_active, is_archived').eq('id', ownerId).maybeSingle(),
  ])
  if (grant.error && !tableMissing(grant.error)) return { ok: false, error: grant.error.message }
  const owner = person.data as { id: string; cqid: string | null; is_active: boolean | null; is_archived: boolean | null } | null
  const refusal = sendAsRefusal({
    ownerId, delegateId,
    granted: !!grant.data,
    ownerActive: !!owner && owner.is_active === true && owner.is_archived !== true,
    ownerIsMember: members.some(m => m.employeeId === ownerId),
    urgent,
  })
  if (refusal) return { ok: false, error: refusal }
  return { ok: true, owner: { employeeId: ownerId, cqid: owner?.cqid ?? members.find(m => m.employeeId === ownerId)?.cqid ?? '' } }
}

export interface SendAsMark { messageId: string; wasThere: boolean; createdAt: string | null }

/**
 * Write who really sent a message, BEFORE the message itself: a message sent
 * for someone never exists without its mark. `wasThere` says an earlier try
 * of the same send already wrote it.
 */
export async function markSendAs(admin: Admin, messageId: string, ownerId: string, delegateId: string): Promise<{ ok: true; mark: SendAsMark } | { ok: false; error: string }> {
  const { data, error } = await admin.from('message_send_as')
    .insert({ message_id: messageId, owner_id: ownerId, delegate_id: delegateId })
    .select('created_at').single()
  if (!error) return { ok: true, mark: { messageId, wasThere: false, createdAt: (data?.created_at as string | undefined) ?? null } }
  if (error.code !== '23505') return { ok: false, error: 'Message not sent. Try again.' }
  const { data: existing } = await admin.from('message_send_as')
    .select('owner_id, delegate_id, created_at').eq('message_id', messageId).maybeSingle()
  // The same id marked for other people is not this send.
  if (!existing || existing.owner_id !== ownerId || existing.delegate_id !== delegateId) return { ok: false, error: 'Message not sent. Try again.' }
  return { ok: true, mark: { messageId, wasThere: true, createdAt: existing.created_at as string } }
}

/** The message was not stored after all: take back the mark this try wrote. */
export async function unmarkSendAs(admin: Admin, mark: SendAsMark | null): Promise<void> {
  if (!mark || mark.wasThere) return
  await admin.from('message_send_as').delete().eq('message_id', mark.messageId).then(undefined, () => undefined)
}

/** A message with this id was already stored: is it this same send, arriving twice? */
export function sameSendAs(mark: SendAsMark, messageCreatedAt: string): boolean {
  return isSameSendAs({ markWasThere: mark.wasThere, messageCreatedAt, markCreatedAt: mark.createdAt })
}

/**
 * Who really sent these messages — only the rows `meId` is part of, as the
 * owner or as the delegate. Nobody else is ever given one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadOnBehalf(admin: any, messageIds: readonly string[], meId: string | undefined): Promise<Map<string, OnBehalf>> {
  const out = new Map<string, OnBehalf>()
  if (!meId || !messageIds.length) return out
  try {
    const { data, error } = await admin.from('message_send_as')
      .select('message_id, owner_id, delegate_id, delegate:delegate_id(cqid)')
      .in('message_id', messageIds)
      .or(`owner_id.eq.${meId},delegate_id.eq.${meId}`)
    if (error) return out
    for (const r of (data ?? []) as { message_id: string; delegate_id: string; delegate: { cqid?: string | null } | { cqid?: string | null }[] | null }[]) {
      const d = Array.isArray(r.delegate) ? r.delegate[0] : r.delegate
      out.set(r.message_id, { byId: r.delegate_id, byCqid: d?.cqid ?? null })
    }
  } catch { /* before the migration: no notes */ }
  return out
}

/** Did this person send this message for someone? They may then delete it, as they could their own. */
export async function sentOnBehalfBy(admin: Admin, messageId: string, delegateId: string): Promise<boolean> {
  const { data } = await admin.from('message_send_as').select('message_id').eq('message_id', messageId).eq('delegate_id', delegateId).maybeSingle()
    .then(r => r, () => ({ data: null }))
  return !!data
}
