import { describe, expect, it } from 'vitest'
import { isClosed, nestWorkThreads, threadSummary, type NestableConversation } from './work-threads'

const conv = (id: string, over: Partial<NestableConversation> = {}): NestableConversation => ({
  id, type: 'group', category: null, clientId: null, clientName: null, unread: 0, pinned: false,
  urgentUnread: false, isMember: true, lastMessage: { createdAt: '2026-12-01T10:00:00Z' }, ...over,
})
const room = conv('room', { type: 'client', clientId: 'c1', lastMessage: { createdAt: '2026-12-01T09:00:00Z' } })
const req = (id: string, over: Partial<NestableConversation> = {}) => conv(id, { type: 'request', category: 'discussion', clientId: 'c1', ...over })

describe('nestWorkThreads', () => {
  it('folds a client\'s request and task chats under the client room', () => {
    const task = conv('t1', { type: 'task', category: 'discussion', clientId: 'c1' })
    const { list, threadsOf } = nestWorkThreads([room, req('r1'), task, conv('other')])
    expect(list.map(c => c.id)).toEqual(['room', 'other'])
    expect(threadsOf.get('room')?.map(c => c.id).sort()).toEqual(['r1', 't1'])
  })

  it('keeps pinned threads and threads with no client room as rows of their own', () => {
    const { list } = nestWorkThreads([room, req('pinned', { pinned: true }), req('elsewhere', { clientId: 'c2' })])
    expect(list.map(c => c.id)).toEqual(['room', 'pinned', 'elsewhere'])
  })

  it('does not fold under a client room I am not in', () => {
    const { list, threadsOf } = nestWorkThreads([{ ...room, isMember: false }, req('r1')])
    expect(list.map(c => c.id)).toEqual(['room', 'r1'])
    expect(threadsOf.size).toBe(0)
  })

  it('puts open threads first, newest first, and dates the room by its newest thread', () => {
    const old = req('old', { lastMessage: { createdAt: '2026-12-01T11:00:00Z' } })
    const fresh = req('fresh', { lastMessage: { createdAt: '2026-12-03T11:00:00Z' } })
    const done = req('done', { workClosed: true, lastMessage: { createdAt: '2026-12-05T11:00:00Z' } })
    const { threadsOf, activityOf } = nestWorkThreads([room, old, done, fresh])
    expect(threadsOf.get('room')?.map(c => c.id)).toEqual(['fresh', 'old', 'done'])
    expect(activityOf.get('room')).toBe('2026-12-05T11:00:00Z')
  })
})

describe('isClosed', () => {
  it('is closed only when the work is finished and nothing new arrived', () => {
    expect(isClosed(req('a'))).toBe(false)
    expect(isClosed(req('b', { workClosed: true }))).toBe(true)
    expect(isClosed(req('c', { workClosed: true, unread: 2 }))).toBe(false)
  })
})

describe('threadSummary', () => {
  it('counts open threads by kind and closed ones apart', () => {
    const list = [req('a'), req('b'), conv('t', { type: 'task', clientId: 'c1' }), req('d', { workClosed: true })]
    expect(threadSummary(list)).toBe('2 requests · 1 task · 1 closed')
  })
})
