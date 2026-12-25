import { describe, expect, it } from 'vitest'
import { applyVisibility, buildRules, cellAt, filterVisible, isOnlyTicked, partnersOfClients, EMPTY_RULES } from './rules'

const MEM = '00000000-0000-0000-0000-00000000000a'
const GIFTS = '00000000-0000-0000-0000-00000000000b'
const WORKS = '00000000-0000-0000-0000-00000000000c'

describe('visibility rules', () => {
  it('with no rules, shows exactly the automatic set', () => {
    const out = applyVisibility(EMPTY_RULES, 'client', { brandId: MEM }, new Set(['a', 'b']), ['a', 'b', 'c'])
    expect([...out].sort()).toEqual(['a', 'b'])
  })

  it('Show adds and Hide removes, only from what is allowed', () => {
    const rules = buildRules([
      { item_type: 'client', item_id: 'c', place_type: 'brand', place_id: MEM, mode: 'show' },
      { item_type: 'client', item_id: 'a', place_type: 'brand', place_id: MEM, mode: 'hide' },
      { item_type: 'client', item_id: 'z', place_type: 'brand', place_id: MEM, mode: 'show' },
    ], [])
    const out = applyVisibility(rules, 'client', { brandId: MEM }, new Set(['a', 'b']), ['a', 'b', 'c'])
    expect([...out].sort()).toEqual(['b', 'c'])            // z is not allowed for this viewer
  })

  it('"only ticked" drops the automatic ones', () => {
    const rules = buildRules(
      [{ item_type: 'partner', item_id: 'p1', place_type: 'brand', place_id: MEM, mode: 'show' }],
      [{ place_type: 'brand', place_id: MEM, item_type: 'partner', only_ticked: true }],
    )
    expect(isOnlyTicked(rules, 'partner', { brandId: MEM })).toBe(true)
    expect(isOnlyTicked(rules, 'client', { brandId: MEM })).toBe(false)
    const out = applyVisibility(rules, 'partner', { brandId: MEM }, new Set(['p2', 'p3']), ['p1', 'p2', 'p3'])
    expect([...out]).toEqual(['p1'])
  })

  it('a department cell wins over its brand; the brand applies otherwise', () => {
    const rules = buildRules([
      { item_type: 'service', item_id: 's1', place_type: 'brand', place_id: MEM, mode: 'hide' },
      { item_type: 'service', item_id: 's1', place_type: 'department', place_id: GIFTS, mode: 'show' },
      { item_type: 'service', item_id: 's2', place_type: 'brand', place_id: MEM, mode: 'hide' },
    ], [])
    const team = { brandId: MEM, departmentId: GIFTS }
    expect(cellAt(rules, 'service', 's1', team)).toBe('show')
    expect(cellAt(rules, 'service', 's2', team)).toBe('hide')
    expect(cellAt(rules, 'service', 's1', { brandId: MEM })).toBe('hide')
    expect(cellAt(rules, 'service', 's1', { brandId: WORKS })).toBeNull()
  })

  it('filterVisible keeps rows untouched with no place (All brands)', () => {
    const rows = [{ id: 'a' }, { id: 'b' }]
    const rules = buildRules([{ item_type: 'client', item_id: 'a', place_type: 'brand', place_id: MEM, mode: 'hide' }], [])
    expect(filterVisible(rules, 'client', null, rows, r => r.id, new Set())).toEqual(rows)
    expect(filterVisible(rules, 'client', { brandId: MEM }, rows, r => r.id, new Set(['a', 'b']))).toEqual([{ id: 'b' }])
  })

  it('partners follow their clients', () => {
    const clients = [
      { id: 'c1', business_partner_id: 'p1' },
      { id: 'c2', business_partner_id: 'p2' },
      { id: 'c3', business_partner_id: null },
    ]
    expect([...partnersOfClients(clients, new Set(['c1', 'c3']))]).toEqual(['p1'])
  })
})
