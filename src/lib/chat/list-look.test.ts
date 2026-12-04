import { describe, expect, it } from 'vitest'
import { DEFAULT_GLASS_PREFS, DEFAULT_LIST_LOOK, GLASS_MODES, LIST_LOOKS, glassModeOf, parseGlassPrefs, parseListLook } from './list-look'

describe('parseListLook', () => {
  it('keeps every known look, classic and glass', () => {
    expect(parseListLook('indigo')).toBe('indigo')
    expect(parseListLook('lavender')).toBe('lavender')
    expect(parseListLook('match')).toBe('match')
    for (const m of GLASS_MODES) expect(parseListLook(`glass-${m.id}`)).toBe(`glass-${m.id}`)
  })
  it('falls back to the default (Liquid Glass) for anything else', () => {
    expect(DEFAULT_LIST_LOOK).toBe('glass-liquid')
    expect(parseListLook(null)).toBe(DEFAULT_LIST_LOOK)
    expect(parseListLook('neon')).toBe(DEFAULT_LIST_LOOK)
    expect(parseListLook('glass-neon')).toBe(DEFAULT_LIST_LOOK)
  })
})

describe('glass looks', () => {
  it('has the six modes, each offered in the picker', () => {
    expect(GLASS_MODES.map(m => m.id)).toEqual(['liquid', 'aurora', 'crystal', 'dream', 'smoked', 'iridescent'])
    expect(LIST_LOOKS.filter(l => glassModeOf(l.id))).toHaveLength(6)
  })
  it('names the glass mode of a look, and none for a classic one', () => {
    expect(glassModeOf('glass-smoked')).toBe('smoked')
    expect(glassModeOf('match')).toBeNull()
  })
})

describe('parseGlassPrefs', () => {
  it('defaults to 42% and see-through', () => {
    expect(parseGlassPrefs(null)).toEqual(DEFAULT_GLASS_PREFS)
    expect(parseGlassPrefs('not json')).toEqual(DEFAULT_GLASS_PREFS)
  })
  it('clamps opacity to 10–90 in steps of 2', () => {
    expect(parseGlassPrefs('{"opacity":5}').opacity).toBe(10)
    expect(parseGlassPrefs('{"opacity":99}').opacity).toBe(90)
    expect(parseGlassPrefs('{"opacity":51}').opacity).toBe(52)
  })
  it('reads reduced transparency only when it is exactly true', () => {
    expect(parseGlassPrefs('{"solid":true}').solid).toBe(true)
    expect(parseGlassPrefs('{"solid":"yes"}').solid).toBe(false)
  })
})
