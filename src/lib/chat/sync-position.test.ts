import { describe, expect, it } from 'vitest'
import { applyChanges, askFrom, laterPosition, SYNC_OVERLAP_MS } from './sync-position'

const m = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({ id, createdAt, deletedAt: null, ...extra })

describe('askFrom', () => {
  it('reaches back by the overlap', () => {
    const at = '2026-12-20T10:00:10.000Z'
    expect(Date.parse(askFrom(at)!)).toBe(Date.parse(at) - SYNC_OVERLAP_MS)
  })
  it('has nothing to ask from without a position', () => {
    expect(askFrom(null)).toBeNull()
    expect(askFrom('')).toBeNull()
    expect(askFrom('not a time')).toBeNull()
  })
})

describe('laterPosition', () => {
  it('never moves back', () => {
    expect(laterPosition('2026-12-20T10:00:00Z', '2026-12-20T09:00:00Z')).toBe('2026-12-20T10:00:00Z')
    expect(laterPosition('2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z')).toBe('2026-12-20T11:00:00Z')
    expect(laterPosition(null, '2026-12-20T11:00:00Z')).toBe('2026-12-20T11:00:00Z')
    expect(laterPosition('2026-12-20T11:00:00Z', undefined)).toBe('2026-12-20T11:00:00Z')
  })
})

describe('applyChanges', () => {
  const held = [m('a', '2026-12-20T09:00:00Z'), m('b', '2026-12-20T09:05:00Z'), m('c', '2026-12-20T09:10:00Z')]

  it('replaces an edited or deleted message where it is', () => {
    const out = applyChanges(held, [m('a', '2026-12-20T09:00:00Z', { body: 'edited' }), m('b', '2026-12-20T09:05:00Z', { deletedAt: '2026-12-20T10:00:00Z' })])
    expect(out.map(x => x.id)).toEqual(['a', 'b', 'c'])
    expect((out[0] as { body?: string }).body).toBe('edited')
    expect(out[1].deletedAt).toBe('2026-12-20T10:00:00Z')
  })

  it('adds new messages in time order', () => {
    const out = applyChanges(held, [m('e', '2026-12-20T09:20:00Z'), m('d', '2026-12-20T09:15:00Z')])
    expect(out.map(x => x.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('leaves out a change older than anything held', () => {
    const out = applyChanges(held, [m('old', '2026-12-19T09:00:00Z')])
    expect(out.map(x => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('keeps a message still being sent last, until its saved copy comes', () => {
    const withPending = [...held, m('tmp-x', '2026-12-20T09:30:00Z')]
    expect(applyChanges(withPending, [m('d', '2026-12-20T09:15:00Z')]).map(x => x.id)).toEqual(['a', 'b', 'c', 'd', 'tmp-x'])
    expect(applyChanges(withPending, [m('x', '2026-12-20T09:30:01Z')]).map(x => x.id)).toEqual(['a', 'b', 'c', 'x'])
  })

  it('never shows one message twice', () => {
    const out = applyChanges(held, [m('c', '2026-12-20T09:10:00Z'), m('c', '2026-12-20T09:10:00Z')])
    expect(out.map(x => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('takes every change into an empty chat', () => {
    expect(applyChanges([], [m('a', '2026-12-20T09:00:00Z')]).map(x => x.id)).toEqual(['a'])
  })

  it('changes nothing with no changes', () => {
    expect(applyChanges(held, [])).toEqual(held)
  })
})
