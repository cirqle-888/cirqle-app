import { describe, it, expect } from 'vitest'
import { comingUp, groupCustomers, nextOccasion, nextYearly, phoneKey, reminderMessage, type SavedCustomer } from './customers'
import type { ShopOrder } from './orders'

const order = (over: Partial<ShopOrder> = {}): ShopOrder => ({
  id: 'o1', brand_id: 'b1', order_no: 'MEM-0001', status: 'delivered', source: 'whatsapp',
  customer_name: 'Anu Thomas', customer_phone: '+91 98470 12345', deliver_to: 'MG Road, Kochi', pincode: '682001',
  items: [{ name: 'Song frame', qty: 1, price: 500 }], extras: [],
  occasion_note: null, needed_by: null,
  items_total: 500, extras_total: 0, delivery_charge: 0, total: 500, amount_paid: 500,
  courier: null, tracking: null, shipped_at: null, delivered_at: null, notes: null,
  created_at: '2026-06-01T10:00:00Z', ...over,
})

const saved = (over: Partial<SavedCustomer> = {}): SavedCustomer => ({
  id: 's1', phone_key: '9847012345', name: null, birthday: null, anniversary: null, notes: null, ...over,
})

describe('phoneKey', () => {
  it('reads the same number typed different ways as one', () => {
    expect(phoneKey('+91 98470 12345')).toBe('9847012345')
    expect(phoneKey('098470-12345')).toBe('9847012345')
    expect(phoneKey('9847012345')).toBe('9847012345')
  })
  it('is null for no number or too few digits', () => {
    expect(phoneKey(null)).toBeNull()
    expect(phoneKey('12345')).toBeNull()
  })
})

describe('nextYearly', () => {
  it('is this year when the day has not passed, next year when it has', () => {
    expect(nextYearly('1990-03-15', '2027-01-02')).toBe('2027-03-15')
    expect(nextYearly('1990-01-01', '2027-01-02')).toBe('2028-01-01')
  })
  it('counts today as coming up', () => {
    expect(nextYearly('2020-01-02', '2027-01-02')).toBe('2027-01-02')
  })
  it('moves 29 February to 28 February in a normal year', () => {
    expect(nextYearly('2024-02-29', '2027-01-02')).toBe('2027-02-28')
  })
})

describe('nextOccasion', () => {
  it('picks the sooner of birthday and anniversary', () => {
    const n = nextOccasion({ birthday: '1995-05-10', anniversary: '2020-02-14' }, [], '2027-01-02')
    expect(n).toEqual({ kind: 'anniversary', on: '2027-02-14', inDays: 43 })
  })
  it('falls back to last year’s order date when nothing is saved', () => {
    const n = nextOccasion(null, ['2026-01-20', null], '2027-01-02')
    expect(n).toEqual({ kind: 'last_order', on: '2027-01-20', inDays: 18 })
  })
  it('ignores an order date that has not passed yet', () => {
    expect(nextOccasion(null, ['2027-01-10'], '2027-01-02')).toBeNull()
  })
  it('does not use order dates once a real date is saved', () => {
    const n = nextOccasion({ birthday: '1995-12-01', anniversary: null }, ['2026-01-20'], '2027-01-02')
    expect(n?.kind).toBe('birthday')
  })
})

describe('groupCustomers', () => {
  it('puts one person’s orders together by phone and adds up the money', () => {
    const list = groupCustomers([
      order({ id: 'a', created_at: '2026-06-01T10:00:00Z', total: 500, amount_paid: 500 }),
      order({ id: 'b', customer_phone: '9847012345', customer_name: 'Anu T', created_at: '2026-12-01T10:00:00Z', status: 'printing', total: 900, amount_paid: 400, deliver_to: 'Thrissur' }),
    ], [], '2027-01-02')
    expect(list).toHaveLength(1)
    const c = list[0]
    expect(c.name).toBe('Anu T')            // the latest order's name
    expect(c.orders).toBe(2)
    expect(c.openOrders).toBe(1)
    expect(c.paid).toBe(900)
    expect(c.value).toBe(1400)
    expect(c.balance).toBe(500)
    expect(c.city).toBe('Thrissur')
    expect(c.orderIds).toEqual(['b', 'a'])
  })
  it('keeps buyers without a phone apart by name', () => {
    const list = groupCustomers([
      order({ id: 'a', customer_phone: null, customer_name: 'Riya' }),
      order({ id: 'b', customer_phone: null, customer_name: ' riya ' }),
      order({ id: 'c', customer_phone: null, customer_name: 'Sara' }),
    ], [], '2027-01-02')
    expect(list.map(c => c.orders).sort()).toEqual([1, 2])
    expect(list.every(c => c.phoneKey === null)).toBe(true)
  })
  it('counts money paid on a cancelled order but not its value', () => {
    const [c] = groupCustomers([order({ status: 'cancelled', total: 800, amount_paid: 300 })], [], '2027-01-02')
    expect(c.orders).toBe(0)
    expect(c.paid).toBe(300)
    expect(c.value).toBe(0)
    expect(c.balance).toBe(0)
  })
  it('uses the saved name and dates', () => {
    const [c] = groupCustomers([order()], [saved({ name: 'Anu Thomas K', birthday: '1994-01-05' })], '2027-01-02')
    expect(c.name).toBe('Anu Thomas K')
    expect(c.next).toEqual({ kind: 'birthday', on: '2027-01-05', inDays: 3 })
  })
})

describe('comingUp and reminderMessage', () => {
  it('lists only occasions within the window, soonest first', () => {
    const list = groupCustomers([
      order({ id: 'a', customer_phone: '9000000001', customer_name: 'Far', needed_by: '2026-06-01' }),
      order({ id: 'b', customer_phone: '9000000002', customer_name: 'Near', needed_by: '2026-01-05' }),
      order({ id: 'c', customer_phone: '9000000003', customer_name: 'Mid', needed_by: '2026-01-25' }),
    ], [], '2027-01-02')
    expect(comingUp(list, 30).map(c => c.name)).toEqual(['Near', 'Mid'])
  })
  it('writes a short, friendly note by first name', () => {
    const msg = reminderMessage({ name: 'Anu Thomas', next: { kind: 'birthday', on: '2027-01-05', inDays: 3 } })
    expect(msg).toContain('Hi Anu')
    expect(msg).toContain('birthday')
    expect(msg).toContain('5 January')
  })
})
