import { describe, expect, it } from 'vitest'
import { canSeeReceipts, latestSeenTarget, readersToShow } from './seen-by'

const group = { type: 'channel', category: null }
const dm = { type: 'dm', category: null }
const notes = { type: 'group', category: 'self' }

describe('canSeeReceipts', () => {
  it('lets the sender see it everywhere', () => {
    expect(canSeeReceipts({ senderId: 'me' }, dm, 'me')).toBe(true)
    expect(canSeeReceipts({ senderId: 'me' }, group, 'me')).toBe(true)
  })
  it('lets every member see it for anyone’s message in a group', () => {
    expect(canSeeReceipts({ senderId: 'other' }, group, 'me')).toBe(true)
  })
  it('not for the other person’s message in a direct chat, my notes, or system posts', () => {
    expect(canSeeReceipts({ senderId: 'other' }, dm, 'me')).toBe(false)
    expect(canSeeReceipts({ senderId: 'other' }, notes, 'me')).toBe(false)
    expect(canSeeReceipts({ senderId: null }, group, 'me')).toBe(false)
    expect(canSeeReceipts({ senderId: 'other' }, null, 'me')).toBe(false)
  })
})

describe('readersToShow', () => {
  it('leaves out the sender and me, once each', () => {
    expect(readersToShow({ senderId: 's', readerIds: ['a', 'me', 's', 'b', 'a'] }, 'me')).toEqual(['a', 'b'])
  })
  it('on my own message shows everyone else who read it', () => {
    expect(readersToShow({ senderId: 'me', readerIds: ['a', 'b'] }, 'me')).toEqual(['a', 'b'])
  })
})

describe('latestSeenTarget', () => {
  const msg = (id: string, extra: Partial<{ deletedAt: string | null; kind: string }> = {}) =>
    ({ id, senderId: 'x', readerIds: [], deletedAt: null, kind: 'text', ...extra })
  it('is the latest real message, whoever sent it', () => {
    expect(latestSeenTarget([msg('1'), msg('2')])).toBe('2')
  })
  it('skips deleted, system and not-yet-sent messages', () => {
    expect(latestSeenTarget([msg('1'), msg('2', { deletedAt: 'x' }), msg('3', { kind: 'system' }), msg('tmp-4')])).toBe('1')
  })
  it('is nothing for an empty chat', () => {
    expect(latestSeenTarget([])).toBeNull()
  })
})
