import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser, hasPermission, type CurrentUser } from '@/lib/permissions/check'
import { PREVIEW_REFUSAL } from '@/lib/permissions/preview'
import { blockedConversationIds } from './unit-lines'
import { loadChatAccess, loadChatAccessRules } from './access-load'
import { canChat } from './access'

/**
 * Signed in and allowed into chat, for something that only READS. Anything that
 * changes data uses requireChatWriter.
 */
export async function requireChatUser() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false as const, error: 'Not signed in.' }
  if (!hasPermission(me, 'chat.access')) return { ok: false as const, error: 'You do not have access to chat.' }
  return { ok: true as const, me }
}

/** requireChatUser for a change: an admin viewing as someone else may look, but never act as them. */
export async function requireChatWriter() {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  if (auth.me.isViewAs) return PREVIEW_REFUSAL
  return auth
}

export async function requireMembership(conversationId: string, employeeId: string) {
  const admin = createAdminClient()
  const { data } = await admin
    .from('conversation_members')
    .select('role')
    .eq('conversation_id', conversationId)
    .eq('employee_id', employeeId)
    .maybeSingle()
  if (!data) return { ok: false as const, error: 'You are not a member of this conversation.' }
  // A business-unit team member may not use a conversation that includes
  // people outside their unit (lib/chat/access → blockedByUnitLine).
  if ((await blockedConversationIds(admin, employeeId, [conversationId])).size) {
    return { ok: false as const, error: 'This conversation includes people outside your unit.' }
  }
  return { ok: true as const, role: data.role as 'owner' | 'moderator' | 'member' }
}

/** Archive/delete blocks all writes, including forwards, polls and schedules. */
export async function requireConversationOpen(conversationId: string, employeeId: string, admin = createAdminClient()) {
  const { data: conv, error } = await admin.from('conversations').select('*').eq('id', conversationId).maybeSingle()
  if (error) return { ok: false as const, error: error.message }
  if (!conv) return { ok: false as const, error: 'Conversation not found.' }
  if (conv.archived_at || conv.deleted_at) return { ok: false as const, error: 'This conversation is archived or deleted. Restore it before making changes.' }
  if (conv.type === 'dm') {
    const { data: pref, error: prefError } = await admin.from('chat_conversation_preferences')
      .select('archived_at, deleted_at').eq('conversation_id', conversationId).eq('employee_id', employeeId).maybeSingle()
    if (prefError && !['42P01', '42703', 'PGRST204', 'PGRST205'].includes(prefError.code ?? '')) return { ok: false as const, error: prefError.message }
    if (pref?.archived_at || pref?.deleted_at) return { ok: false as const, error: 'Restore this chat from your Archive manager before making changes.' }
  }
  return { ok: true as const, conversation: conv }
}

/** Announcement replies remain open, but an archived room never accepts posts. */
export async function requireCanPost(
  me: CurrentUser,
  conversationId: string,
  role: 'owner' | 'moderator' | 'member',
  isThreadReply = false,
) {
  const admin = createAdminClient()
  const live = await requireConversationOpen(conversationId, me.employeeId, admin)
  if (!live.ok) return live
  const conv = live.conversation
  if (conv.type === 'dm') {
    const rules = await loadChatAccessRules(admin)
    if (rules.length) {
      const { data: members } = await admin.from('conversation_members').select('employee_id').eq('conversation_id', conversationId)
      const other = (members ?? []).find(m => m.employee_id !== me.employeeId)?.employee_id
      if (other && !canChat(await loadChatAccess(admin, me, rules), me.employeeId, other)) {
        return { ok: false as const, error: 'Direct chat with this person is turned off by your admin.' }
      }
    }
  }
  if (isThreadReply || conv.posting !== 'admins') return { ok: true as const }
  if (me.isAdmin || hasPermission(me, 'chat.moderate') || role === 'owner' || role === 'moderator') return { ok: true as const }
  return { ok: false as const, error: 'Only admins can post in this channel. You can react, or reply in a thread.' }
}
