import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'
import { mergeFetched, readInboxItem } from './push-inbox'

const msg = (id: string, createdAt: string, body = id): ChatMessage => ({
  id, conversationId: 'c', senderId: 's', senderName: null, senderCqid: 'CQ1', body, kind: 'text', createdAt,
  editedAt: null, deletedAt: null, parentId: null, metadata: {}, replyCount: 0, reactions: {}, attachments: [],
  readerIds: [], deliveredIds: [], playedByIds: [],
})
const C = '22222222-2222-4222-8222-222222222222'
const item = (data: Record<string, unknown>, ok = true) => ({ conversationId: C, json: JSON.stringify({ ok, data }) })

describe('readInboxItem', () => {
  const data = { owner: 'me', conversationId: C, messages: [msg('a', '2026-12-20T09:00:00Z')], nextCursor: null, syncAt: '2026-12-20T09:01:00Z' }
  it('reads a good answer for this person', () => {
    expect(readInboxItem(item(data), 'me')?.messages).toHaveLength(1)
  })
  it('drops an answer for someone else, for another chat, a refusal or rubbish', () => {
    expect(readInboxItem(item(data), 'someone-else')).toBeNull()
    expect(readInboxItem(item({ ...data, conversationId: 'other' }), 'me')).toBeNull()
    expect(readInboxItem(item(data, false), 'me')).toBeNull()
    expect(readInboxItem({ conversationId: C, json: 'not json' }, 'me')).toBeNull()
    expect(readInboxItem({ conversationId: C }, 'me')).toBeNull()
  })
})

describe('mergeFetched', () => {
  const fetched = { owner: 'me', conversationId: C, messages: [msg('b', '2026-12-20T09:05:00Z', 'edited'), msg('c', '2026-12-20T09:10:00Z')], nextCursor: 'n', syncAt: '2026-12-20T09:11:00Z' }
  it('starts a copy from the page when none is kept', () => {
    const out = mergeFetched(null, fetched)
    expect(out.messages.map(m => m.id)).toEqual(['b', 'c'])
    expect(out.cursor).toBe('n')
    expect(out.syncAt).toBe('2026-12-20T09:11:00Z')
  })
  it('lays the page over the kept copy and keeps its sync position', () => {
    const kept = { key: 'k', owner: 'me', conversationId: C, at: 0, messages: [msg('a', '2026-12-20T09:00:00Z'), msg('b', '2026-12-20T09:05:00Z')], cursor: 'old', stars: ['a'], syncAt: '2026-12-20T09:06:00Z' }
    const out = mergeFetched(kept, fetched)
    expect(out.messages.map(m => [m.id, m.body])).toEqual([['a', 'a'], ['b', 'edited'], ['c', 'c']])
    expect(out.cursor).toBe('old')
    expect(out.stars).toEqual(['a'])
    expect(out.syncAt).toBe('2026-12-20T09:06:00Z')
  })
})
