import { describe, expect, it } from 'vitest'
import { chatOfPush, chatsOfPushes } from './push-sync'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

describe('chatOfPush', () => {
  it('reads the chat from the alert tag', () => {
    expect(chatOfPush({ tag: `msg:${A}` })).toBe(A)
  })
  it('reads it from the data, or from the link', () => {
    expect(chatOfPush({ data: { conversationId: A } })).toBe(A)
    expect(chatOfPush({ data: { tag: `msg:${B}` } })).toBe(B)
    expect(chatOfPush({ data: { url: `/dashboard/chat?c=${B}` } })).toBe(B)
  })
  it('ignores anything that is not a chat message', () => {
    expect(chatOfPush({ tag: 'reminder:123' })).toBeNull()
    expect(chatOfPush({ tag: 'msg:not-an-id' })).toBeNull()
    expect(chatOfPush({ data: { url: '/dashboard/invoices' } })).toBeNull()
    expect(chatOfPush({ data: 'x' })).toBeNull()
    expect(chatOfPush(null)).toBeNull()
  })
})

describe('chatsOfPushes', () => {
  it('names each chat once, newest alert first', () => {
    expect(chatsOfPushes([{ tag: `msg:${A}` }, { tag: `msg:${B}` }, { tag: `msg:${A}` }, { tag: 'reminder:1' }])).toEqual([A, B])
  })
})
