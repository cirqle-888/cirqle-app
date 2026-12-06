import { describe, it, expect } from 'vitest'
import { safeEqual } from './safe-equal'

describe('safeEqual', () => {
  it('is true only for the same value', () => {
    expect(safeEqual('s3cret-token-value', 's3cret-token-value')).toBe(true)
    expect(safeEqual('s3cret-token-value', 's3cret-token-valuE')).toBe(false)
  })

  it('refuses a different length without throwing', () => {
    expect(safeEqual('short', 'a-much-longer-secret')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })

  it('never matches an empty or missing value', () => {
    expect(safeEqual('', '')).toBe(false)
    expect(safeEqual(undefined, undefined)).toBe(false)
    expect(safeEqual(null, 'x')).toBe(false)
    expect(safeEqual('undefined', undefined)).toBe(false)
  })

  it('compares bytes, so multi-byte text works', () => {
    expect(safeEqual('ടോക്കൺ', 'ടോക്കൺ')).toBe(true)
    expect(safeEqual('é', 'e')).toBe(false)
  })
})
