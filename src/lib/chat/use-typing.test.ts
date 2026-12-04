import { describe, expect, it } from 'vitest'
import { pruneTyping, typingTopic, TYPING_TTL_MS } from './use-typing'

describe('pruneTyping', () => {
  const now = 100_000
  it('drops quiet typists and empty chats', () => {
    const map = { a: { p1: { cqid: 'CQ1', at: now - TYPING_TTL_MS - 1 } }, b: { p2: { cqid: 'CQ2', at: now - 100 } } }
    expect(pruneTyping(map, now)).toEqual({ b: { p2: { cqid: 'CQ2', at: now - 100 } } })
  })
  it('returns the same object when nothing changed', () => {
    const map = { b: { p2: { cqid: 'CQ2', at: now - 100 } } }
    expect(pruneTyping(map, now)).toBe(map)
  })
})

describe('typingTopic', () => {
  it('is shared by everyone in the chat', () => {
    expect(typingTopic('abc')).toBe('chat-typing:abc')
  })
})
