'use server'

/**
 * Chat: who may send messages on whose behalf (lib/chat/send-as).
 *
 * Only the owner gives or takes back the permission, and only for themselves.
 * The sends themselves check it again every time (chat/actions → sendMessage,
 * sendVoiceMessage), so taking it back works at once.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireChatUser, requireChatWriter } from '@/lib/chat/guards'
import { isUuid } from '@/lib/chat/work-thread'
import type { SendAsOwner } from '@/lib/chat/send-as'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export interface SendAsSettings {
  /** People who let me send as them. */
  canSendAs: SendAsOwner[]
  /** People I let send as me. */
  allowed: SendAsOwner[]
  /** False until the database has been updated for this feature. */
  ready: boolean
}

const NOT_READY = 'Sending on behalf is not switched on yet. The database update for it has not been applied.'
const tableMissing = (error: { code?: string } | null | undefined): boolean =>
  !!error && ['42P01', 'PGRST204', 'PGRST205'].includes(error.code ?? '')

type Row = { owner_id: string; delegate_id: string; owner: { cqid?: string | null } | { cqid?: string | null }[] | null; delegate: { cqid?: string | null } | { cqid?: string | null }[] | null }
const cqidOf = (p: Row['owner']): string => (Array.isArray(p) ? p[0]?.cqid : p?.cqid) ?? ''

export async function getSendAsSettings(): Promise<Result<SendAsSettings>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const meId = auth.me.employeeId
  const admin = createAdminClient()
  const { data, error } = await admin.from('chat_send_as_grants')
    .select('owner_id, delegate_id, owner:owner_id(cqid), delegate:delegate_id(cqid)')
    .or(`owner_id.eq.${meId},delegate_id.eq.${meId}`)
  if (error) {
    if (tableMissing(error)) return { ok: true, data: { canSendAs: [], allowed: [], ready: false } }
    return { ok: false, error: error.message }
  }
  const rows = (data ?? []) as Row[]
  return {
    ok: true,
    data: {
      canSendAs: rows.filter(r => r.delegate_id === meId).map(r => ({ employeeId: r.owner_id, cqid: cqidOf(r.owner) })),
      allowed: rows.filter(r => r.owner_id === meId).map(r => ({ employeeId: r.delegate_id, cqid: cqidOf(r.delegate) })),
      ready: true,
    },
  }
}

/** Let this person send chat messages as me, or stop them. Always about MY name: nobody sets it for another. */
export async function setSendAsAllowed(delegateId: string, allow: boolean): Promise<Result<null>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const meId = auth.me.employeeId
  if (!isUuid(delegateId) || delegateId === meId) return { ok: false, error: 'Choose someone else.' }
  const admin = createAdminClient()

  if (!allow) {
    const { error } = await admin.from('chat_send_as_grants').delete().eq('owner_id', meId).eq('delegate_id', delegateId)
    if (error) return { ok: false, error: tableMissing(error) ? NOT_READY : error.message }
    return { ok: true, data: null }
  }

  const { data: person } = await admin.from('employees').select('id, is_active, is_archived').eq('id', delegateId).maybeSingle()
  if (!person || person.is_active !== true || person.is_archived === true) return { ok: false, error: 'This person is not an active member of the team.' }
  const { error } = await admin.from('chat_send_as_grants')
    .upsert({ owner_id: meId, delegate_id: delegateId }, { onConflict: 'owner_id,delegate_id', ignoreDuplicates: true })
  if (error) return { ok: false, error: tableMissing(error) ? NOT_READY : error.message }
  return { ok: true, data: null }
}
