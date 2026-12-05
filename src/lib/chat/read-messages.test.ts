import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/(dashboard)/dashboard/chat/actions', () => ({ getMessages: vi.fn() }))

import { chatsToWarm } from './read-messages'

const chat = (id: string, unread: number, at: string | null) =>
  ({ id, unread, lastMessage: at ? { createdAt: at } : null })

describe('chatsToWarm', () => {
  const list = [
    chat('quiet-old', 0, '2026-12-01T10:00:00Z'),
    chat('unread-old', 3, '2026-11-20T10:00:00Z'),
    chat('quiet-new', 0, '2026-12-05T10:00:00Z'),
    chat('empty', 0, null),
    chat('unread-new', 1, '2026-12-05T09:00:00Z'),
  ]

  it('puts unread chats first, then the most recent', () => {
    expect(chatsToWarm(list, () => false)).toEqual(['unread-new', 'unread-old', 'quiet-new', 'quiet-old'])
  })

  it('skips chats already held and chats with no messages', () => {
    expect(chatsToWarm(list, id => id === 'unread-new')).toEqual(['unread-old', 'quiet-new', 'quiet-old'])
  })

  it('stops at the limit', () => {
    expect(chatsToWarm(list, () => false, 2)).toEqual(['unread-new', 'unread-old'])
  })
})
