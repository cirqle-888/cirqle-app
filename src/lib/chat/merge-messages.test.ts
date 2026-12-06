import { describe, expect, it } from 'vitest'
import { mergeLatestPage, overlaps, settleMessage, savedIdOf, isPending, trimToLatest } from './merge-messages'

const row = (id: string, minute: number) => ({ id, createdAt: `2026-12-06T10:${String(minute).padStart(2, '0')}:00.000Z` })
const ids = (rows: { id: string }[]) => rows.map(r => r.id)

describe('mergeLatestPage', () => {
  it('opening a chat: the page replaces the copy that was held ready', () => {
    const shown = [row('a', 1), row('b', 2)]
    const fresh = [row('a', 1), row('b', 2), row('c', 3)]
    expect(ids(mergeLatestPage(shown, fresh))).toEqual(['a', 'b', 'c'])
  })

  it('keeps a message that arrived live while the page was on its way', () => {
    const shown = [row('a', 1), row('live', 4)]
    const fresh = [row('a', 1), row('b', 2)]
    expect(ids(mergeLatestPage(shown, fresh, { liveIds: new Set(['live']) }))).toEqual(['a', 'b', 'live'])
  })

  it('keeps a message newer than the page even when nobody flagged it', () => {
    const shown = [row('a', 1), row('newer', 9)]
    expect(ids(mergeLatestPage(shown, [row('a', 1), row('b', 2)]))).toEqual(['a', 'b', 'newer'])
  })

  it('does not repeat a live message the page already has', () => {
    const shown = [row('a', 1), row('b', 2)]
    const fresh = [row('a', 1), row('b', 2)]
    expect(ids(mergeLatestPage(shown, fresh, { liveIds: new Set(['b']) }))).toEqual(['a', 'b'])
  })

  it('puts live messages in time order after the page', () => {
    const shown = [row('y', 9), row('x', 8)]
    expect(ids(mergeLatestPage(shown, [row('a', 1)], { liveIds: new Set(['x', 'y']) }))).toEqual(['a', 'x', 'y'])
  })

  it('keeps a message of mine that is still being sent, last', () => {
    const shown = [row('a', 1), row('tmp-1', 5)]
    expect(ids(mergeLatestPage(shown, [row('a', 1), row('b', 2)]))).toEqual(['a', 'b', 'tmp-1'])
  })

  it('drops the pending copy once the page has the saved message', () => {
    const shown = [row('a', 1), row('tmp-m1', 5)]
    expect(ids(mergeLatestPage(shown, [row('a', 1), row('m1', 5)]))).toEqual(['a', 'm1'])
  })

  it('a stale row that is neither in the page nor live goes (deleted, or cleared)', () => {
    const shown = [row('a', 1), row('gone', 2), row('c', 3)]
    expect(ids(mergeLatestPage(shown, [row('a', 1), row('c', 3)]))).toEqual(['a', 'c'])
  })

  it('catching up: earlier pages stay when asked to', () => {
    const shown = [row('old1', 1), row('old2', 2), row('a', 5), row('b', 6)]
    const fresh = [row('a', 5), row('b', 6), row('c', 7)]
    expect(ids(mergeLatestPage(shown, fresh, { keepOlder: true }))).toEqual(['old1', 'old2', 'a', 'b', 'c'])
  })

  it('catching up: a row inside the page’s stretch that the server no longer has is dropped', () => {
    const shown = [row('old', 1), row('a', 5), row('deleted', 6), row('b', 7)]
    const fresh = [row('a', 5), row('b', 7)]
    expect(ids(mergeLatestPage(shown, fresh, { keepOlder: true }))).toEqual(['old', 'a', 'b'])
  })

  it('an empty page empties the chat but keeps what is live or pending', () => {
    const shown = [row('a', 1), row('live', 2), row('tmp-x', 3)]
    expect(ids(mergeLatestPage(shown, [], { liveIds: new Set(['live']), keepOlder: true }))).toEqual(['live', 'tmp-x'])
  })
})

describe('overlaps', () => {
  it('is true when one message is in both', () => {
    expect(overlaps([row('a', 1), row('b', 2)], [row('b', 2), row('c', 3)])).toBe(true)
  })
  it('is false across a gap, and for empty lists', () => {
    expect(overlaps([row('a', 1)], [row('c', 3)])).toBe(false)
    expect(overlaps([], [row('c', 3)])).toBe(false)
    expect(overlaps([row('a', 1)], [])).toBe(false)
  })
})

describe('settleMessage', () => {
  it('takes the place of the pending copy, where it stands', () => {
    const list = [row('a', 1), row('tmp-m1', 2), row('b', 3)]
    expect(ids(settleMessage(list, row('m1', 2)))).toEqual(['a', 'm1', 'b'])
  })
  it('takes the place of the live copy that arrived first', () => {
    const list = [row('a', 1), row('m1', 2)]
    const saved = { ...row('m1', 2), full: true }
    expect(settleMessage(list, saved)[1]).toBe(saved)
  })
  it('never leaves two rows for one message', () => {
    const list = [row('m1', 2), row('tmp-m1', 2), row('b', 3)]
    expect(ids(settleMessage(list, row('m1', 2)))).toEqual(['m1', 'b'])
  })
  it('joins the end when it is new here', () => {
    expect(ids(settleMessage([row('a', 1)], row('m1', 2)))).toEqual(['a', 'm1'])
  })
})

describe('ids and trimming', () => {
  it('reads the saved id out of a pending one', () => {
    expect(isPending('tmp-abc')).toBe(true)
    expect(isPending('abc')).toBe(false)
    expect(savedIdOf('tmp-abc')).toBe('abc')
    expect(savedIdOf('abc')).toBe('abc')
  })
  it('trims only past the limit', () => {
    const list = Array.from({ length: 10 }, (_, i) => i)
    expect(trimToLatest(list, 10, 4)).toBeNull()
    expect(trimToLatest(list, 9, 4)).toEqual([6, 7, 8, 9])
  })
})
