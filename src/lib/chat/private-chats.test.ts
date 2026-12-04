import { describe, expect, it } from 'vitest'
import { parsePrivateChats, withoutHidden, NO_PRIVATE } from './private-chats'

describe('parsePrivateChats', () => {
  it('reads what was saved', () => {
    expect(parsePrivateChats(JSON.stringify({ ids: ['a', 'b'], hiding: true }))).toEqual({ ids: ['a', 'b'], hiding: true })
  })
  it('falls back to nothing private on bad input', () => {
    expect(parsePrivateChats(null)).toEqual(NO_PRIVATE)
    expect(parsePrivateChats('not json')).toEqual(NO_PRIVATE)
    expect(parsePrivateChats('{"ids":"x","hiding":"yes"}')).toEqual(NO_PRIVATE)
  })
  it('drops junk and repeats', () => {
    expect(parsePrivateChats(JSON.stringify({ ids: ['a', 'a', 3, '', null, 'b'] })).ids).toEqual(['a', 'b'])
  })
})

describe('withoutHidden', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  it('hides private chats only while hiding is on', () => {
    expect(withoutHidden(list, { ids: ['b'], hiding: true }).map(c => c.id)).toEqual(['a', 'c'])
    expect(withoutHidden(list, { ids: ['b'], hiding: false })).toBe(list)
  })
  it('returns the same list when nothing is private', () => {
    expect(withoutHidden(list, { ids: [], hiding: true })).toBe(list)
  })
})
