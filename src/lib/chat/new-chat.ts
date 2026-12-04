/**
 * Starting a chat: who to list, in what order, and what the new chat looks
 * like before the server has sent it back.
 *
 * Kept free of React and of the server so it can be tested on its own. The
 * people list holds CQIDs only — `name` is always empty on the wire and is
 * carried solely because the display helper takes both.
 */

import type { ChatConversation, ChatMember } from '@/app/(dashboard)/dashboard/chat/actions'

export type ChatPerson = { id: string; name: string; cqid: string }

/** The direct chat I already have with this person, if the list holds one. */
export function existingDirectChat(conversations: ChatConversation[], meId: string, personId: string): ChatConversation | null {
  if (!personId || personId === meId) return null
  return conversations.find(c =>
    c.type === 'dm' && c.isMember && c.members.length === 2
    && c.members.some(m => m.employeeId === meId) && c.members.some(m => m.employeeId === personId)) ?? null
}

export type PersonRow = { person: ChatPerson; conversationId: string | null; lastAt: string }

/**
 * People I already talk to first, the most recent conversation on top; then
 * everyone else by CQID (CQID2 before CQID10). I am never in my own list.
 */
export function orderPeople(people: ChatPerson[], conversations: ChatConversation[], meId: string): PersonRow[] {
  const chatByPerson = new Map<string, ChatConversation>()
  for (const c of conversations) {
    if (c.type !== 'dm' || !c.isMember || c.members.length !== 2) continue
    const other = c.members.find(m => m.employeeId !== meId)
    if (other && !chatByPerson.has(other.employeeId)) chatByPerson.set(other.employeeId, c)
  }
  const seen = new Set<string>()
  const rows: PersonRow[] = []
  for (const person of people) {
    if (person.id === meId || seen.has(person.id)) continue
    seen.add(person.id)
    const chat = chatByPerson.get(person.id)
    rows.push({ person, conversationId: chat?.id ?? null, lastAt: chat?.lastMessage?.createdAt ?? '' })
  }
  const byCqid = (a: PersonRow, b: PersonRow) => a.person.cqid.localeCompare(b.person.cqid, undefined, { numeric: true, sensitivity: 'base' })
  return rows.sort((a, b) => {
    if (!!a.conversationId !== !!b.conversationId) return a.conversationId ? -1 : 1
    if (a.conversationId && a.lastAt !== b.lastAt) return b.lastAt.localeCompare(a.lastAt)
    return byCqid(a, b)
  })
}

/** Search by CQID or by what the viewer is shown for the person. "12" finds CQID012. */
export function matchesPerson(person: ChatPerson, query: string, label: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return person.cqid.toLowerCase().includes(q) || label.toLowerCase().includes(q)
}

/** "Pulari Restaurant & Bakes" → "pulari-restaurant-bakes": a channel named after a client or department. */
export function slugFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
}

const BLANK = {
  topic: null, unread: 0, lastMessage: null, clientName: null, clientLogoUrl: null, customName: null,
  archivedAt: null, deletedAt: null, pinned: false, urgentUnread: false, notifyLevel: 'all',
  blocked: false, canRestore: false, canPost: true, isMember: true,
} as const

/**
 * A direct chat that was just created, as the list will show it once it has
 * been read back — so the chat can open now instead of after that read.
 */
export function newDirectChat(id: string, me: { employeeId: string; cqid: string }, person: ChatPerson): ChatConversation {
  const members: ChatMember[] = [
    { employeeId: me.employeeId, name: '', cqid: me.cqid, role: 'member' },
    { employeeId: person.id, name: '', cqid: person.cqid, role: 'member' },
  ]
  return {
    ...BLANK, id, type: 'dm', name: person.cqid || 'Direct message', isPrivate: true, category: null, members,
    clientId: null, departmentId: null, posting: 'all', keepOriginals: false,
    // Read back with the list a moment later; until then nothing destructive is offered.
    canDelete: false, canRename: false, canArchive: false,
    lastReadAt: new Date().toISOString(),
  }
}

/** A channel that was just created, the same way. I am its owner. */
export function newChannel(id: string, me: { employeeId: string; cqid: string }, input: {
  name: string; topic: string; isPrivate: boolean; category: 'general' | 'internal' | 'department' | 'client'
  clientId: string | null; departmentId: string | null; posting: 'all' | 'admins'; people: ChatPerson[]
}): ChatConversation {
  const members: ChatMember[] = [
    { employeeId: me.employeeId, name: '', cqid: me.cqid, role: 'owner' },
    ...input.people.filter(p => p.id !== me.employeeId).map(p => ({ employeeId: p.id, name: '', cqid: p.cqid, role: 'member' as const })),
  ]
  return {
    ...BLANK, id, type: 'channel', name: input.name.replace(/^#/, ''), topic: input.topic || null, isPrivate: input.isPrivate,
    category: input.category, members, clientId: input.clientId, departmentId: input.departmentId, posting: input.posting, keepOriginals: false,
    canDelete: false, canRename: false, canArchive: false,
    lastReadAt: new Date().toISOString(),
  }
}
