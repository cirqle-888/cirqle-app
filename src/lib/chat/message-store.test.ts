import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { pageToStore, isFresh, readChatPage, saveChatPage, clearChatPages, STORED_PAGE, STORED_MAX_AGE_MS } from './message-store'
import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'

const msg = (id: string, createdAt: string) => ({ id, createdAt }) as ChatMessage
const pending = (id: string) => id.startsWith('tmp-')

describe('messages kept on the device', () => {
  it('keeps saved messages only, never one still being sent', () => {
    const out = pageToStore([msg('a', '1'), msg('tmp-1', '2')], 'cur', pending)
    expect(out.messages.map(m => m.id)).toEqual(['a'])
    expect(out.cursor).toBe('cur')
  })
  it('keeps the latest page, and "older" then starts before the first one kept', () => {
    const many = Array.from({ length: STORED_PAGE + 5 }, (_, i) => msg(`m${i}`, String(1000 + i)))
    const out = pageToStore(many, 'old-cursor', pending)
    expect(out.messages).toHaveLength(STORED_PAGE)
    expect(out.messages[0].id).toBe('m5')
    expect(out.cursor).toBe('1005')
  })
  it('a page unused for 30 days is not shown', () => {
    expect(isFresh({ at: 1000 }, 1000 + STORED_MAX_AGE_MS - 1)).toBe(true)
    expect(isFresh({ at: 1000 }, 1000 + STORED_MAX_AGE_MS)).toBe(false)
    expect(isFresh(null)).toBe(false)
  })
  it('does nothing, and never throws, where there is no device storage', async () => {
    await expect(saveChatPage('me', 'c', { messages: [msg('a', '1')], cursor: null })).resolves.toBeUndefined()
    await expect(readChatPage('me', 'c')).resolves.toBeNull()
    await expect(clearChatPages()).resolves.toBeUndefined()
  })
})

describe('the chat screen uses the device copy safely', () => {
  const chat = readFileSync('src/app/(dashboard)/dashboard/chat/chat-client.tsx', 'utf8')
  it('opens a chat on the device copy and lets the server page replace it', () => {
    expect(chat).toMatch(/readChatPage\(me\.employeeId, id\)\.then\(page => \{\s*if \(!page \|\| !page\.messages\.length \|\| answered \|\| activeIdRef\.current !== id\) return/)
    expect(chat).toMatch(/mergeLatestPage\(stored \? prev\.filter\(m => !stored\.has\(m\.id\)\) : prev, fresh/)
  })
  it('removes chats the server no longer lists, and a cleared chat', () => {
    expect(chat).toMatch(/pruneChatPages\(me\.employeeId, conversations\.map\(c => c\.id\)\)/)
    expect(chat.match(/void dropChatPage\(me\.employeeId, conv\.id\)/g)).toHaveLength(2)
  })
  it('keeps nothing while an admin views as someone else', () => {
    expect(readFileSync('src/app/(dashboard)/dashboard/chat/page.tsx', 'utf8')).toMatch(/keepOnDevice=\{!me\.isViewAs\}/)
    expect(chat).toMatch(/if \(!keepOnDeviceRef\.current\) return/)
  })
  it('signing out removes everything', () => {
    expect(readFileSync('src/components/layout/sidebar.tsx', 'utf8').match(/await clearChatPages\(\)/g)).toHaveLength(2)
  })
})
