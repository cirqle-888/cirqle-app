import { describe, expect, it } from 'vitest'
import { takeGroupedRows } from './use-progressive-list'

const group = (key: string, n: number) => ({ key, rows: Array.from({ length: n }, (_, i) => `${key}${i}`) })

describe('takeGroupedRows', () => {
  it('cuts a single group, which is just the ungrouped list', () => {
    const [only] = takeGroupedRows([group('all', 500)], 60)
    expect(only.rows).toHaveLength(60)
    expect(only.rows[0]).toBe('all0')
    expect(only.key).toBe('all')
  })

  it('returns a single group untouched when it already fits', () => {
    const all = group('all', 40)
    expect(takeGroupedRows([all], 60)).toEqual([all])
  })

  it('never cuts a day in half: its heading states how many rows it has', () => {
    const days = [group('a', 30), group('b', 50), group('c', 10)]
    const shown = takeGroupedRows(days, 60)
    // 30 rows are not enough, so the second day is drawn whole (80 rows).
    expect(shown.map(g => g.key)).toEqual(['a', 'b'])
    expect(shown[1].rows).toHaveLength(50)
  })

  it('keeps the order and stops once the limit is reached', () => {
    const days = [group('a', 60), group('b', 5), group('c', 5)]
    expect(takeGroupedRows(days, 60).map(g => g.key)).toEqual(['a'])
  })

  it('draws every group when the limit covers them all', () => {
    const days = [group('a', 3), group('b', 4)]
    expect(takeGroupedRows(days, 1000)).toEqual(days)
  })

  it('draws nothing from an empty list', () => {
    expect(takeGroupedRows([] as { rows: string[] }[], 60)).toEqual([])
  })
})
