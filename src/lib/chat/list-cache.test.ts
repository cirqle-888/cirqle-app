import { describe, expect, it } from 'vitest'
import { clearChatLists, readChatList, writeChatList } from './list-cache'
import type { ChatConversation } from '@/app/(dashboard)/dashboard/chat/actions'

function fakeStore() {
  const m = new Map<string, string>()
  return {
    get length() { return m.size },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v) },
    removeItem: (k: string) => { m.delete(k) },
    map: m,
  }
}
const conv = (id: string) => ({ id, type: 'dm', name: id, members: [], unread: 0 }) as unknown as ChatConversation
const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

describe('chat list kept on the device', () => {
  it('gives back the list that was saved', () => {
    const s = fakeStore()
    writeChatList('me', [conv('a'), conv('b')], NOW, s)
    expect(readChatList('me', NOW + 1000, s)?.map(c => c.id)).toEqual(['a', 'b'])
  })

  it("never shows one person's list to another", () => {
    const s = fakeStore()
    writeChatList('me', [conv('a')], NOW, s)
    expect(readChatList('someone-else', NOW, s)).toBeNull()
  })

  it("removes anyone else's list when a new person's is saved", () => {
    const s = fakeStore()
    writeChatList('first', [conv('a')], NOW, s)
    writeChatList('second', [conv('b')], NOW, s)
    expect(readChatList('first', NOW, s)).toBeNull()
    expect(s.map.size).toBe(1)
  })

  it('drops a list older than a week', () => {
    const s = fakeStore()
    writeChatList('me', [conv('a')], NOW, s)
    expect(readChatList('me', NOW + 7 * DAY + 1, s)).toBeNull()
    expect(readChatList('me', NOW + 7 * DAY - 1, s)).not.toBeNull()
  })

  it('is removed on sign-out, and other storage is left alone', () => {
    const s = fakeStore()
    s.setItem('cirqle.theme', 'dark')
    writeChatList('me', [conv('a')], NOW, s)
    clearChatLists(s)
    expect(readChatList('me', NOW, s)).toBeNull()
    expect(s.getItem('cirqle.theme')).toBe('dark')
  })

  it('reads nothing from a damaged or empty copy', () => {
    const s = fakeStore()
    s.setItem('cirqle.chat.list.v1.me', '{not json')
    expect(readChatList('me', NOW, s)).toBeNull()
    s.setItem('cirqle.chat.list.v1.me', JSON.stringify({ at: NOW, list: [{ nope: 1 }] }))
    expect(readChatList('me', NOW, s)).toBeNull()
    writeChatList('me', [], NOW, s)
    expect(s.getItem('cirqle.chat.list.v1.me')).toBeNull()
  })

  it('does not throw when storage is full', () => {
    const s = fakeStore()
    const full = { ...s, get length() { return s.length }, setItem: () => { throw new Error('quota') } }
    expect(() => writeChatList('me', [conv('a')], NOW, full)).not.toThrow()
    expect(readChatList('me', NOW, full)).toBeNull()
  })
})
