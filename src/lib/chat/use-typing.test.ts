import { describe, expect, it } from 'vitest'
import { activityLabel, pruneTyping, typingLabel, typingTopic, TYPING_TTL_MS } from './use-typing'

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

describe('typing or recording', () => {
  const name = (cqid: string) => cqid
  it('says recording only when that is what everyone is doing', () => {
    expect(typingLabel(['CQ1'])).toBe('CQ1 is typing…')
    expect(typingLabel(['CQ1'], true)).toBe('CQ1 is recording audio…')
    expect(activityLabel([{ cqid: 'CQ1', recording: true }], name, false)).toBe('CQ1 is recording audio…')
    expect(activityLabel([{ cqid: 'CQ1', recording: true }, { cqid: 'CQ2' }], name, false)).toBe('CQ1 and CQ2 are typing…')
  })
  it('a direct chat needs no name', () => {
    expect(activityLabel([{ cqid: 'CQ1', recording: true }], name, true)).toBe('recording audio…')
    expect(activityLabel([{ cqid: 'CQ1' }], name, true)).toBe('typing…')
    expect(activityLabel([], name, true)).toBe('')
  })
})
