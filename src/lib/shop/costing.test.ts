import { describe, expect, it } from 'vitest'
import { addonCost, cleanCosting, hasTarget, itemLabel, planCost } from './costing'

// Made-up figures: what things really cost is not kept in the code.
describe('a hamper with two plans', () => {
  const c = cleanCosting({
    name: 'Sample', waste_pct: 10,
    plans: [{ key: 's', name: 'Small', price: 200, labour: 20 }, { key: 'b', name: 'Big', price: 400, labour: 20 }],
    items: [{ name: 'Box', now: 50, target: 40, qty: { s: 1, b: 1 } }, { name: 'Jar', now: 10, qty: { s: 0.5, b: 5 } }],
    addons: [{ name: 'Card', cost: 10, price: 20 }, { name: 'Lamp', cost: 100, price: 110 }],
  })
  it('adds items, waste and the making charge', () => {
    expect(c.plans.map(p => planCost(c, p).total)).toEqual([80.5, 130])
    expect(c.plans.map(p => planCost(c, p).left)).toEqual([119.5, 270])
  })
  it('uses the target where there is one', () => {
    expect(c.plans.map(p => planCost(c, p, 'target').total)).toEqual([69.5, 119])
    expect(hasTarget(c)).toBe(true)
  })
  it('works out each extra, with waste', () => {
    expect(addonCost(c, c.addons[0])).toEqual({ total: 11, left: 9, lowestPrice: 13, belowLowest: false })
    expect(addonCost(c, c.addons[1]).belowLowest).toBe(true)
    expect(c.addons[0].status).toBe('proposed')
  })
  it('knows when no item costs are added yet', () => {
    const empty = { ...c, items: [] }
    expect(planCost(empty, c.plans[0])).toMatchObject({ known: false, belowLowest: false })
  })
})

describe('planCost', () => {
  const base = { id: 'x', name: 'X', waste_pct: 0, items: [{ name: 'Box', now: 90, qty: { a: 1 } }] }
  it('counts the courier only when delivery is free', () => {
    const c = cleanCosting({ ...base, plans: [{ key: 'a', name: 'A', price: 200, courier: 50, delivery: 'extra' }] })
    expect(planCost(c, c.plans[0]).total).toBe(90)
    expect(planCost(c, { ...c.plans[0], delivery: 'free' }).total).toBe(140)
  })
  it('flags a price that leaves less than 10%', () => {
    const c = cleanCosting({ ...base, plans: [{ key: 'a', name: 'A', price: 100 }] })
    expect(planCost(c, c.plans[0])).toMatchObject({ lowestPrice: 100, belowLowest: false })
    expect(planCost(c, { ...c.plans[0], price: 99 }).belowLowest).toBe(true)
  })
})

describe('cleanCosting', () => {
  it('drops broken rows and quantities of plans that are gone', () => {
    const c = cleanCosting({
      name: '  Box  ', waste_pct: 'x',
      plans: [{ key: 'a', name: 'A', price: '-5', status: 'odd' }, { key: 'a', name: 'Twice' }, { key: 'b' }, null],
      items: [{ name: 'Jar', now: '15', target: '', qty: { a: '2', gone: 4 } }, { name: '' }, 'junk'],
    })
    expect(c).toMatchObject({ name: 'Box', waste_pct: 0, note: null })
    expect(c.plans).toEqual([{ key: 'a', name: 'A', price: 0, status: 'proposed', labour: 0, delivery: 'extra', courier: null }])
    expect(c.items).toEqual([{ name: 'Jar', now: 15, target: null, estimate: true, qty: { a: 2 } }])
    expect(hasTarget(c)).toBe(false)
  })
  it('labels quantities', () => {
    expect([itemLabel('Jar', 6), itemLabel('Sweets', 0.5), itemLabel('Dress', 1)]).toEqual(['Jar × 6', 'Sweets × ½', 'Dress'])
  })
})
