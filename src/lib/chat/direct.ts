/**
 * Direct (1:1) chats: find the live one between two people, or start it.
 *
 * Shared by the chat's own "message this person" (getOrCreateDm in
 * chat/actions.ts) and by pending-work reminders sent from the Cirqle MCP, so
 * both land in the same conversation. Whether the two may chat at all is the
 * caller's check (canChat): this only finds or makes the room.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, 'public', any>

export type DmResult = { ok: true; data: { id: string } } | { ok: false; error: string }

/** A missing optional schema is tolerated on reads, never on mutations. */
export function isManagementSchemaMissing(error: { code?: string; message: string }) {
  return ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')
}

/** A conversation_members row joined to its conversation's type. */
export interface Membership {
  conversation_id: string
  conversation: unknown
}

/** Every conversation `employeeId` belongs to, with its type: what findOrCreateDm starts from. */
export function membershipsOf(admin: Admin, employeeId: string) {
  return admin
    .from('conversation_members')
    .select('conversation_id, conversation:conversation_id(type)')
    .eq('employee_id', employeeId)
}

const one = (v: unknown): Record<string, unknown> | null =>
  ((Array.isArray(v) ? v[0] : v) ?? null) as Record<string, unknown> | null

/**
 * The live DM between `meId` and `otherId`, created when there is none.
 * `memberships` is `meId`'s rows from membershipsOf, when the caller already
 * started reading them; left out, they are read here.
 */
export async function findOrCreateDm(
  admin: Admin,
  meId: string,
  otherId: string,
  memberships?: readonly Membership[] | null,
): Promise<DmResult> {
  const mine = memberships ?? ((await membershipsOf(admin, meId)).data as Membership[] | null) ?? []
  // Existing DM = a type='dm' conversation whose member set is exactly {me, other}.
  const dmIds = mine.filter(r => one(r.conversation)?.type === 'dm').map(r => r.conversation_id)
  if (dmIds.length) {
    const { data: shared } = await admin
      .from('conversation_members')
      .select('conversation_id, conversation:conversation_id(archived_at)')
      .in('conversation_id', dmIds)
      .eq('employee_id', otherId)
    // Skip an archived DM: reusing it would return a conversation that every
    // sidebar filters out, so the pair could never message each other again.
    const liveDm = ((shared ?? []) as Membership[]).find(r => !one(r.conversation)?.archived_at)
    if (liveDm) {
      const { data: preference, error: preferenceError } = await admin.from('chat_conversation_preferences')
        .select('archived_at, deleted_at').eq('conversation_id', liveDm.conversation_id).eq('employee_id', meId).maybeSingle()
      if (preferenceError && !isManagementSchemaMissing(preferenceError)) return { ok: false, error: preferenceError.message }
      if (preference?.archived_at || preference?.deleted_at) return { ok: false, error: 'This chat is in your Archive manager. Restore it there to continue.' }
      // Compatibility for old per-member hide markers before the migration.
      await admin.from('conversation_members')
        .update({ hidden_at: null })
        .eq('conversation_id', liveDm.conversation_id).eq('employee_id', meId)
      return { ok: true, data: { id: liveDm.conversation_id } }
    }
  }

  const { data: conv, error } = await admin
    .from('conversations')
    .insert({ type: 'dm', is_private: true, created_by: meId })
    .select('id').single()
  if (error || !conv) return { ok: false, error: error?.message ?? 'Could not start the chat.' }
  const { error: memErr } = await admin.from('conversation_members').insert([
    { conversation_id: conv.id, employee_id: meId, role: 'member' },
    { conversation_id: conv.id, employee_id: otherId, role: 'member' },
  ])
  if (memErr) return { ok: false, error: memErr.message }
  return { ok: true, data: { id: conv.id as string } }
}
