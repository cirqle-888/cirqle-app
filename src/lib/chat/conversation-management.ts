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

/**
 * Changing what kind of room a chat is, after it was made — a team channel
 * that turns out to be a client's, say. Messages and members never change;
 * only where the room sits in the list and what it is linked to.
 */
export type RoomKind = 'general' | 'internal' | 'department' | 'client'
export const ROOM_KINDS: readonly { kind: RoomKind; label: string; hint: string }[] = [
  { kind: 'general', label: 'Channel', hint: 'A team channel, listed under Team.' },
  { kind: 'client', label: 'Client', hint: 'Linked to a client, listed under Clients.' },
  { kind: 'department', label: 'Department', hint: 'A department’s room, listed under Departments.' },
  { kind: 'internal', label: 'Internal', hint: 'An official private room: only the people added see it.' },
]
const isRoomKind = (value: unknown): value is RoomKind => ROOM_KINDS.some(k => k.kind === value)

/** Only channels and groups people made can change kind — never a direct chat, my notes, or a room that belongs to a task, request, plan or campaign. */
export function canChangeRoomKind(conv: { type: string; category?: string | null }): boolean {
  return (conv.type === 'channel' || conv.type === 'group') && conv.category !== 'self' && conv.category !== 'discussion'
}

/** The kind a room is now, in the same four words the form offers. */
export function roomKindOf(conv: { category?: string | null }): RoomKind {
  return isRoomKind(conv.category) ? conv.category : 'general'
}

export interface RoomKindPatch { type?: 'channel'; category: RoomKind; client_id: string | null; department_id: string | null; is_private?: true }

/**
 * The columns to write for a change of kind. A room is never made public by
 * this: a private room stays private (its history was written in private), and
 * an internal room is always private.
 */
export function roomKindPatch(input: { kind: unknown; clientId?: string | null; departmentId?: string | null }):
  { ok: true; patch: RoomKindPatch } | { ok: false; error: string } {
  if (!isRoomKind(input.kind)) return { ok: false, error: 'Choose a chat type.' }
  if (input.kind === 'client') {
    if (!input.clientId) return { ok: false, error: 'Choose the client this chat is for.' }
    // A client's room is a channel: that is what keeps it to one live room per client.
    return { ok: true, patch: { type: 'channel', category: 'client', client_id: input.clientId, department_id: null } }
  }
  if (input.kind === 'department') return { ok: true, patch: { category: 'department', client_id: null, department_id: input.departmentId || null } }
  if (input.kind === 'internal') return { ok: true, patch: { category: 'internal', client_id: null, department_id: null, is_private: true } }
  return { ok: true, patch: { category: 'general', client_id: null, department_id: null } }
}
