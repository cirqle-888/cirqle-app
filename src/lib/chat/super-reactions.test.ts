import { describe, it, expect } from 'vitest'
import {
  SUPER_KINDS, SUPER_THEMES, applySuperToggle, buildSuperReactions, burstKindFor, burstParticles, isSuperKey, isSuperKind,
  mySuperKind, readSuperReactions, rememberSeen, summarizeSuper, superKindOf, superReactionKey, superSeenKey, unseenSuper,
  type SuperReaction,
} from './super-reactions'

const r = (kind: SuperReaction['kind'], by: string, at: string, cqid: string | null = null): SuperReaction => ({ kind, by, cqid, at })

describe('super reaction values', () => {
  it('round-trips a kind and rejects anything else', () => {
    expect(superReactionKey('fire')).toBe('super:fire')
    expect(superKindOf('super:fire')).toBe('fire')
    expect(superKindOf('super:nope')).toBeNull()
    expect(superKindOf('🔥')).toBeNull()
    expect(superKindOf('sticker:abc')).toBeNull()
    expect(isSuperKey('super:nope')).toBe(true)
    expect(isSuperKey('👍')).toBe(false)
    expect(isSuperKind('legend')).toBe(true)
    expect(isSuperKind('__proto__')).toBe(false)
  })

  it('fits the reaction column limit and has a theme for every kind', () => {
    for (const kind of SUPER_KINDS) {
      expect(superReactionKey(kind).length).toBeLessThanOrEqual(16)
      expect(SUPER_THEMES[kind].kind).toBe(kind)
      expect(SUPER_THEMES[kind].glyphs.length).toBeGreaterThan(0)
    }
    expect(SUPER_KINDS.length).toBeGreaterThanOrEqual(4)
  })
})

describe('reading and building the list', () => {
  it('reads metadata and drops malformed entries', () => {
    expect(readSuperReactions({})).toEqual([])
    expect(readSuperReactions(null)).toEqual([])
    expect(readSuperReactions({ superReactions: 'x' })).toEqual([])
    expect(readSuperReactions({ superReactions: [
      { kind: 'fire', by: 'e1', cqid: 'CQID004', at: '2026-12-06T10:00:00Z' },
      { kind: 'bogus', by: 'e2', at: '2026-12-06T10:00:00Z' },
      { kind: 'love', by: '', at: '2026-12-06T10:00:00Z' },
      { kind: 'love', by: 'e3', at: '2026-12-06T10:01:00Z' },
      null,
    ] })).toEqual([r('fire', 'e1', '2026-12-06T10:00:00Z', 'CQID004'), r('love', 'e3', '2026-12-06T10:01:00Z')])
  })

  it('builds one per person (their latest), oldest first, ignoring ordinary reactions', () => {
    const list = buildSuperReactions([
      { emoji: 'super:fire', employee_id: 'e1', created_at: '2026-12-06T10:05:00Z' },
      { emoji: '👍', employee_id: 'e2', created_at: '2026-12-06T10:00:00Z' },
      { emoji: 'super:love', employee_id: 'e1', created_at: '2026-12-06T10:01:00Z' },
      { emoji: 'super:legend', employee_id: 'e2', created_at: '2026-12-06T10:02:00Z' },
      { emoji: 'super:junk', employee_id: 'e3', created_at: '2026-12-06T10:03:00Z' },
    ], new Map([['e1', 'CQID004'], ['e2', 'CQID005']]))
    expect(list).toEqual([
      r('legend', 'e2', '2026-12-06T10:02:00Z', 'CQID005'),
      r('fire', 'e1', '2026-12-06T10:05:00Z', 'CQID004'),
    ])
  })
})

describe('giving and taking back', () => {
  const me = { employeeId: 'me', cqid: 'CQID001' }
  const base = [r('fire', 'e1', '2026-12-06T10:00:00Z')]

  it('adds mine, swaps it for another kind, and takes it back with the same kind', () => {
    const given = applySuperToggle(base, me, 'love', '2026-12-06T11:00:00Z')
    expect(mySuperKind(given, 'me')).toBe('love')
    expect(given).toHaveLength(2)
    const swapped = applySuperToggle(given, me, 'rocket', '2026-12-06T11:01:00Z')
    expect(swapped.filter(x => x.by === 'me')).toEqual([r('rocket', 'me', '2026-12-06T11:01:00Z', 'CQID001')])
    expect(applySuperToggle(swapped, me, 'rocket', '2026-12-06T11:02:00Z')).toEqual(base)
  })
})

describe('which theme a message wears', () => {
  it('is null with nothing given', () => {
    expect(summarizeSuper([])).toBeNull()
  })

  it('goes to the kind given most often', () => {
    const s = summarizeSuper([
      r('love', 'a', '2026-12-06T10:00:00Z'),
      r('fire', 'b', '2026-12-06T10:01:00Z'),
      r('love', 'c', '2026-12-06T10:02:00Z'),
      r('legend', 'd', '2026-12-06T10:09:00Z'),
    ])!
    expect(s.theme).toBe('love')
    expect(s.total).toBe(4)
    expect(s.groups.map(g => g.kind)).toEqual(['love', 'legend', 'fire'])
    expect(s.groups[0].people.map(p => p.by)).toEqual(['a', 'c'])
  })

  it('breaks a tie by the most recent', () => {
    expect(summarizeSuper([r('fire', 'a', '2026-12-06T10:00:00Z'), r('rocket', 'b', '2026-12-06T10:05:00Z')])!.theme).toBe('rocket')
  })
})

describe('the burst plays once per person', () => {
  const list = [r('fire', 'a', '2026-12-06T10:00:00Z'), r('love', 'b', '2026-12-06T10:03:00Z')]

  it('finds what this device has not shown yet, ignoring the time', () => {
    const seen = new Set([superSeenKey('m1', { kind: 'fire', by: 'a' })])
    expect(unseenSuper('m1', list, seen)).toEqual([list[1]])
    expect(unseenSuper('m2', list, seen)).toEqual(list)
    expect(burstKindFor(unseenSuper('m2', list, seen))).toBe('love')
    expect(burstKindFor([])).toBeNull()
  })

  it('keeps the stored list short and without repeats', () => {
    expect(rememberSeen(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(rememberSeen(['a', 'b', 'c'], ['d'], 3)).toEqual(['b', 'c', 'd'])
  })
})

describe('burst particles', () => {
  it('are the same for the same message and differ between messages', () => {
    expect(burstParticles('celebrate', 'm1')).toEqual(burstParticles('celebrate', 'm1'))
    expect(burstParticles('celebrate', 'm1')).not.toEqual(burstParticles('celebrate', 'm2'))
  })

  it('stay short, few and inside the bubble at the start, for every kind', () => {
    for (const kind of SUPER_KINDS) {
      const ps = burstParticles(kind, 'seed')
      expect(ps.length).toBe(14)
      for (const p of ps) {
        expect(p.delay + p.duration).toBeLessThanOrEqual(1700)
        expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(100)
        expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(100)
        expect(p.glyph || p.color).toBeTruthy()
      }
    }
    expect(burstParticles('fire', 's', 500)).toHaveLength(24)
  })

  it('confetti mixes coloured pieces with glyphs; legend and rocket lead with their emoji', () => {
    const c = burstParticles('celebrate', 'x')
    expect(c.some(p => p.color && !p.glyph)).toBe(true)
    expect(c.some(p => p.glyph)).toBe(true)
    expect(burstParticles('legend', 'x')[0].glyph).toBe('🏆')
    expect(burstParticles('rocket', 'x')[0].glyph).toBe('🚀')
  })
})
