import { describe, expect, it } from 'vitest'
import { badgeText, countChatUnread } from './unread-store'
import { mentionsMe } from './mentions'

const c = (unread: number, notifyLevel: 'all' | 'mentions' | 'none' = 'all', mentionUnread = 0, isMember = true) =>
  ({ unread, notifyLevel, mentionUnread, isMember })

describe('countChatUnread', () => {
  it('counts chats with something unread, and their messages', () => {
    expect(countChatUnread([c(3), c(0), c(1, 'mentions')])).toEqual({ chats: 2, messages: 4, mentions: 0 })
  })
  it('leaves muted chats out unless they mention me', () => {
    expect(countChatUnread([c(5, 'none')])).toEqual({ chats: 0, messages: 0, mentions: 0 })
    expect(countChatUnread([c(5, 'none', 2)])).toEqual({ chats: 1, messages: 2, mentions: 2 })
  })
  it('counts mentions everywhere and ignores rooms I am not in', () => {
    expect(countChatUnread([c(4, 'all', 1), c(9, 'all', 3, false)])).toEqual({ chats: 1, messages: 4, mentions: 1 })
  })
})

describe('badgeText', () => {
  it('caps at 99+', () => {
    expect(badgeText(7)).toBe('7')
    expect(badgeText(120)).toBe('99+')
  })
})

describe('mentionsMe', () => {
  it('reads the mentions list in message metadata', () => {
    expect(mentionsMe({ mentions: ['a', 'b'] }, 'b')).toBe(true)
    expect(mentionsMe({ mentions: ['a'] }, 'b')).toBe(false)
    expect(mentionsMe(null, 'b')).toBe(false)
    expect(mentionsMe({ mentions: 'b' }, 'b')).toBe(false)
  })
})
