import { describe, it, expect } from 'vitest'
import {
  findAdoptableClient, inHouseBrandOf, inHouseClientCode, inHouseIndex, isInHouseClient,
  nextNumericClientCode, taskOwnerFor, withoutInHouse,
} from './in-house'

const index = inHouseIndex([
  { id: 'c-mem', own_brand_id: 'memoura' },
  { id: 'c-real', own_brand_id: null },
  { id: 'c-ds', own_brand_id: 'deal-studio' },
])

describe('in-house index', () => {
  it('keeps only clients that stand for a brand', () => {
    expect(index.size).toBe(2)
    expect(inHouseBrandOf('c-mem', index)).toBe('memoura')
    expect(inHouseBrandOf('c-real', index)).toBeNull()
    expect(inHouseBrandOf(null, index)).toBeNull()
    expect(isInHouseClient('c-ds', index)).toBe(true)
    expect(isInHouseClient('c-real', index)).toBe(false)
  })
  it('is empty for nothing', () => {
    expect(inHouseIndex(null).size).toBe(0)
  })
})

describe('keeping in-house clients out of client lists', () => {
  it('drops them by index and by their own column', () => {
    const rows = [
      { id: 'c-real' },
      { id: 'c-mem' },
      { id: 'c-other', own_brand_id: 'cirqle-social' },
      { id: 'c-two', own_brand_id: null },
    ]
    expect(withoutInHouse(rows, index).map(r => r.id)).toEqual(['c-real', 'c-two'])
  })
})

describe('who a new task belongs to', () => {
  it('leaves a real client alone', () => {
    expect(taskOwnerFor('c-real', index)).toEqual({ client_id: 'c-real' })
    expect(taskOwnerFor(null, index)).toEqual({ client_id: null })
    expect(taskOwnerFor('', index)).toEqual({ client_id: null })
  })
  it('turns an in-house client into internal work for its brand, so it is never billed', () => {
    expect(taskOwnerFor('c-mem', index)).toEqual({ client_id: null, brand_id: 'memoura', scope: 'company' })
  })
})

describe('in-house client code', () => {
  it('uses the brand short code', () => {
    expect(inHouseClientCode({ name: 'Memoura', slug: 'memoura', short_code: 'mem' })).toBe('MEM')
  })
  it('falls back to the slug, never a plain number', () => {
    expect(inHouseClientCode({ name: 'Deal Studio', slug: 'deal-studio', short_code: null })).toBe('DEAL-STUDIO')
    expect(inHouseClientCode({ name: '2024', slug: '2024', short_code: '99' })).toBe('BRAND-2024')
  })
})

describe('adopting an existing client for a brand', () => {
  const rows = [
    { id: '1', code: '071', name: 'Some Shop', own_brand_id: null },
    { id: '2', code: 'MEM', name: 'Memoura', own_brand_id: null },
    { id: '3', code: 'X', name: 'Deal Studio', own_brand_id: null },
    { id: '4', code: 'CS', name: 'Cirqle Social', own_brand_id: 'other' },
  ]
  it('matches by code first, then by name', () => {
    expect(findAdoptableClient(rows, { name: 'Memoura', slug: 'memoura', short_code: 'MEM' })?.id).toBe('2')
    expect(findAdoptableClient(rows, { name: 'Deal Studio', slug: 'deal-studio', short_code: 'DS' })?.id).toBe('3')
  })
  it('never takes a client already linked to a brand', () => {
    expect(findAdoptableClient(rows, { name: 'Cirqle Social', slug: 'cirqle-social', short_code: 'CS' })).toBeNull()
  })
})

describe('next client code', () => {
  it('ignores in-house codes when numbering real clients', () => {
    expect(nextNumericClientCode(['MEM', 'DS', '073', '072'])).toBe('074')
    expect(nextNumericClientCode([])).toBe('001')
    expect(nextNumericClientCode([null, 'ABC'])).toBe('001')
  })
})
