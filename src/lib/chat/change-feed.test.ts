import { describe, expect, it } from 'vitest'
import { isFeedCursor, isFeedMissing, planFeed, settleFeed, type FeedRow } from './change-feed'

const row = (c: string, k: FeedRow['k'], m: string | null = null): FeedRow => ({ c, k, m })

describe('a position', () => {
  it('is what the database writes and nothing else', () => {
    expect(isFeedCursor('812345:0')).toBe(true)
    for (const v of ['', '5', '5:', ':5', '-1:2', '1:2:3', '1:2;drop', '2026-12-22T00:00:00Z']) expect(isFeedCursor(v)).toBe(false)
  })
  it('knows a database that has no list yet from one that failed', () => {
    expect(isFeedMissing({ code: 'PGRST202' })).toBe(true)
    expect(isFeedMissing({ code: '57014', message: 'timeout' })).toBe(false)
  })
})

describe('planFeed', () => {
  it('reads each changed message once and leaves the list alone', () => {
    expect(planFeed([row('a', 'message', 'm1'), row('a', 'message', 'm1'), row('b', 'message', 'm2')], new Set()))
      .toEqual({ resetChats: [], messageIds: ['m1', 'm2'], listChanged: false })
  })
  it('a chat that starts again is not also patched message by message', () => {
    expect(planFeed([row('a', 'message', 'm1'), row('a', 'reset'), row('b', 'message', 'm2')], new Set()))
      .toEqual({ resetChats: ['a'], messageIds: ['m2'], listChanged: true })
  })
  it('says nothing at all about a chat closed to this person', () => {
    expect(planFeed([row('a', 'message', 'm1'), row('a', 'chat')], new Set(['a'])))
      .toEqual({ resetChats: [], messageIds: [], listChanged: false })
  })
})

describe('settleFeed', () => {
  it('what is no longer there, or was cleared, comes off the phone', () => {
    const found = [
      { id: 'm1', conversation_id: 'a', created_at: '2026-12-01T10:00:00Z' },
      { id: 'm2', conversation_id: 'a', created_at: '2026-12-03T10:00:00Z' },
      { id: 'm3', conversation_id: 'b', created_at: '2026-12-01T10:00:00Z' },
    ]
    const { rows, gone } = settleFeed(['m1', 'm2', 'm3', 'm4'], found, new Map([['a', '2026-12-02T00:00:00Z']]))
    expect(rows.map(r => r.id)).toEqual(['m2', 'm3'])
    expect(gone).toEqual(['m1', 'm4'])
  })
})
