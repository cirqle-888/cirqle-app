import { describe, expect, it } from 'vitest'
import type { ChatConversation } from '@/app/(dashboard)/dashboard/chat/actions'
import { existingDirectChat, matchesPerson, newChannel, newDirectChat, orderPeople, slugFromName } from './new-chat'

const me = { employeeId: 'me', cqid: 'CQID001' }
const person = (n: number) => ({ id: `p${n}`, name: '', cqid: `CQID${String(n).padStart(3, '0')}` })

function dm(id: string, otherId: string, lastAt: string | null, extra: Partial<ChatConversation> = {}): ChatConversation {
  return {
    ...newDirectChat(id, me, { id: otherId, name: '', cqid: otherId.toUpperCase() }),
    lastMessage: lastAt ? { body: 'hi', senderName: null, senderCqid: null, createdAt: lastAt } : null,
    ...extra,
  }
}

describe('existingDirectChat', () => {
  const chats = [dm('a', 'p2', '2026-11-01T10:00:00Z'), dm('b', 'p3', null)]

  it('finds the chat I already have with someone', () => {
    expect(existingDirectChat(chats, 'me', 'p2')?.id).toBe('a')
    expect(existingDirectChat(chats, 'me', 'p3')?.id).toBe('b')
  })

  it('finds nothing for a person I have never messaged, or for myself', () => {
    expect(existingDirectChat(chats, 'me', 'p9')).toBeNull()
    expect(existingDirectChat(chats, 'me', 'me')).toBeNull()
    expect(existingDirectChat(chats, 'me', '')).toBeNull()
  })

  it('does not mistake a channel the two of us are in for a direct chat', () => {
    const channel = newChannel('c', me, {
      name: 'design', topic: '', isPrivate: false, category: 'general', clientId: null, departmentId: null, posting: 'all', people: [person(2)],
    })
    expect(existingDirectChat([channel], 'me', 'p2')).toBeNull()
  })

  it('ignores a direct chat I am not a member of', () => {
    expect(existingDirectChat([dm('a', 'p2', null, { isMember: false })], 'me', 'p2')).toBeNull()
  })
})

describe('orderPeople', () => {
  const people = [person(10), person(2), person(3), person(4), { id: 'me', name: '', cqid: 'CQID001' }]
  const chats = [dm('old', 'p3', '2026-11-01T10:00:00Z'), dm('new', 'p10', '2026-11-20T10:00:00Z'), dm('quiet', 'p4', null)]

  it('puts people I talk to first, most recent on top, a silent chat after them', () => {
    const rows = orderPeople(people, chats, 'me')
    expect(rows.map(r => r.person.id)).toEqual(['p10', 'p3', 'p4', 'p2'])
    expect(rows.map(r => r.conversationId)).toEqual(['new', 'old', 'quiet', null])
  })

  it('never lists me, and lists nobody twice', () => {
    const rows = orderPeople([...people, person(2)], chats, 'me')
    expect(rows.some(r => r.person.id === 'me')).toBe(false)
    expect(rows.filter(r => r.person.id === 'p2')).toHaveLength(1)
  })

  it('orders everyone else by the number in the CQID, not as text', () => {
    const rows = orderPeople([person(10), person(9), person(100), person(2)], [], 'me')
    expect(rows.map(r => r.person.cqid)).toEqual(['CQID002', 'CQID009', 'CQID010', 'CQID100'])
  })

  it('leaves out someone I have a chat with but may no longer message', () => {
    // p7 is not in the people the server says I can reach.
    const rows = orderPeople([person(2)], [dm('x', 'p7', '2026-11-20T10:00:00Z')], 'me')
    expect(rows.map(r => r.person.id)).toEqual(['p2'])
  })
})

describe('matchesPerson', () => {
  const p = person(12)
  it('matches on any part of the CQID, whatever the case', () => {
    expect(matchesPerson(p, '12', 'CQID012')).toBe(true)
    expect(matchesPerson(p, 'cqid0', 'CQID012')).toBe(true)
    expect(matchesPerson(p, '13', 'CQID012')).toBe(false)
  })
  it('matches on what the viewer is shown', () => {
    expect(matchesPerson(p, 'shown', 'Shown Label')).toBe(true)
  })
  it('matches everyone when nothing is typed', () => {
    expect(matchesPerson(p, '   ', 'CQID012')).toBe(true)
  })
})

describe('slugFromName', () => {
  it('makes a channel name out of a client or department name', () => {
    expect(slugFromName('Pulari Restaurant & Bakes')).toBe('pulari-restaurant-bakes')
    expect(slugFromName('  Social Media  ')).toBe('social-media')
    expect(slugFromName('x'.repeat(80))).toHaveLength(40)
  })
})

describe('a chat shown before the server sends it back', () => {
  it('a direct chat is titled with the CQID and can be posted in at once', () => {
    const c = newDirectChat('id1', me, person(5))
    expect(c).toMatchObject({ id: 'id1', type: 'dm', name: 'CQID005', isMember: true, canPost: true, blocked: false, unread: 0 })
    expect(c.members.map(m => m.employeeId)).toEqual(['me', 'p5'])
    // Nothing destructive is offered until the real row has been read.
    expect([c.canDelete, c.canRename, c.canArchive]).toEqual([false, false, false])
  })

  it('a channel has me as owner and the people I added as members', () => {
    const c = newChannel('id2', me, {
      name: '#launch', topic: 'Diwali', isPrivate: true, category: 'client', clientId: 'cl1', departmentId: null, posting: 'admins',
      people: [person(2), { id: 'me', name: '', cqid: 'CQID001' }],
    })
    expect(c).toMatchObject({ type: 'channel', name: 'launch', topic: 'Diwali', isPrivate: true, category: 'client', clientId: 'cl1', posting: 'admins' })
    expect(c.members).toEqual([
      { employeeId: 'me', name: '', cqid: 'CQID001', role: 'owner' },
      { employeeId: 'p2', name: '', cqid: 'CQID002', role: 'member' },
    ])
  })
})
