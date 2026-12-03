import { describe, expect, it } from 'vitest'
import { parseSectionPrefs, toggleIn } from './section-prefs'

describe('parseSectionPrefs', () => {
  it('reads saved lists and drops junk', () => {
    expect(parseSectionPrefs('{"collapsed":["Clients","Clients",3],"hidden":["Team"]}'))
      .toEqual({ collapsed: ['Clients'], hidden: ['Team'] })
  })
  it('falls back to nothing collapsed or hidden', () => {
    expect(parseSectionPrefs(null)).toEqual({ collapsed: [], hidden: [] })
    expect(parseSectionPrefs('not json')).toEqual({ collapsed: [], hidden: [] })
  })
})

describe('toggleIn', () => {
  it('toggles and forces', () => {
    expect(toggleIn([], 'a')).toEqual(['a'])
    expect(toggleIn(['a'], 'a')).toEqual([])
    expect(toggleIn(['a'], 'a', true)).toEqual(['a'])
    expect(toggleIn([], 'a', false)).toEqual([])
  })
})
