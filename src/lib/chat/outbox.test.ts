import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { failedOffline, inSendOrder, waitingBubbles, listOutbox, queueOutbox, type OutboxEntry } from './outbox'
import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'

const text = (id: string, conversationId: string, createdAt: string): OutboxEntry => ({
  kind: 'text', id, owner: 'me', conversationId, createdAt, replyToId: null, body: id, urgent: false,
  bubble: { id: `pending:${id}`, createdAt } as ChatMessage,
})

describe('messages written with no connection', () => {
  it('a lost connection is worth keeping for; a refusal from the server is not', () => {
    expect(failedOffline(new TypeError('Failed to fetch'), true)).toBe(true)
    expect(failedOffline(new Error('You are not in this chat.'), true)).toBe(false)
    expect(failedOffline(new Error('anything'), false)).toBe(true)
  })
  it('go out in the order they were written', () => {
    expect(inSendOrder([text('b', 'c', '2'), text('a', 'c', '1')]).map(e => e.id)).toEqual(['a', 'b'])
  })
  it('are drawn again in their own chat, once', () => {
    const all = [text('b', 'c1', '2'), text('a', 'c1', '1'), text('x', 'c2', '3')]
    expect(waitingBubbles(all, 'c1', new Set(['pending:a'])).map(m => m.id)).toEqual(['pending:b'])
  })
  it('where there is no device storage nothing is kept, and the caller is told', async () => {
    await expect(queueOutbox(text('a', 'c', '1'))).resolves.toBe(false)
    await expect(listOutbox('me')).resolves.toEqual([])
  })
})

describe('the chat screen', () => {
  const chat = readFileSync('src/app/(dashboard)/dashboard/chat/chat-client.tsx', 'utf8')
  it('keeps a text and a voice note that failed for lack of a connection', () => {
    expect(chat).toMatch(/failedOffline\(error\) && await queueOutbox\(\{\s*kind: 'text', id: clientId/)
    expect(chat).toMatch(/failedOffline\(error\) && await queueOutbox\(\{\s*kind: 'voice'/)
  })
  it('sends a waiting text under the id it was written with, so a retry makes no double', () => {
    expect(chat).toMatch(/sendMessage\(entry\.conversationId, entry\.body, \{ replyToId: entry\.replyToId, urgent: entry\.urgent, clientId: entry\.id \}\)/)
  })
  it('tries again when the connection or the window comes back, and stops while still offline', () => {
    expect(chat).toMatch(/window\.addEventListener\('online', go\)/)
    expect(chat).toMatch(/if \(failedOffline\(error\)\) return/)
  })
  it('queues nothing while an admin views as someone else', () => {
    expect(chat).toMatch(/if \(flushing\.current \|\| !keepOnDeviceRef\.current\) return/)
  })
})
