import { describe, expect, it } from 'vitest'
import { parseListLook, DEFAULT_LIST_LOOK } from './list-look'

describe('parseListLook', () => {
  it('accepts the known looks', () => {
    expect(parseListLook('indigo')).toBe('indigo')
    expect(parseListLook('lavender')).toBe('lavender')
    expect(parseListLook('match')).toBe('match')
  })
  it('falls back to the default for anything else', () => {
    expect(parseListLook(null)).toBe(DEFAULT_LIST_LOOK)
    expect(parseListLook('neon')).toBe(DEFAULT_LIST_LOOK)
    expect(DEFAULT_LIST_LOOK).toBe('match')
  })
})
