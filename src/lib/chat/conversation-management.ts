/** Shared policy for UI capabilities and server authorization. */
export const ENTITY_ROOM_TYPES = new Set(['task', 'project', 'request', 'client', 'plan', 'plan_item'])

export function canManageConversation(input: {
  type: string; isMember: boolean; role?: string | null; isCreator: boolean; canModerate: boolean
}) {
  if (input.type === 'dm') return input.isMember
  return input.canModerate || (input.isMember && (
    input.role === 'owner' || input.role === 'moderator' ||
    (!ENTITY_ROOM_TYPES.has(input.type) && input.isCreator)
  ))
}

export type ConversationState = 'active' | 'archived' | 'deleted'
export function conversationState(archivedAt?: string | null, deletedAt?: string | null): ConversationState {
  return deletedAt ? 'deleted' : archivedAt ? 'archived' : 'active'
}

export function validateConversationName(value: unknown): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: 'Enter a conversation name.' }
  const name = value.trim().replace(/\s+/g, ' ')
  if (!name) return { ok: false, error: 'Enter a conversation name.' }
  if (name.length > 80) return { ok: false, error: 'Use 80 characters or fewer.' }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(name)) return { ok: false, error: 'Remove unsupported characters from the name.' }
  return { ok: true, name }
}
