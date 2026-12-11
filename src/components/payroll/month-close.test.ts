import { describe, it, expect } from 'vitest'
import { bigChange } from './month-close'

describe('bigChange — which nets get a warning mark in Review', () => {
  it('no last month, nothing to compare', () => { expect(bigChange(9000, null)).toBe(false) })
  it('small moves are normal', () => {
    expect(bigChange(10500, 10000)).toBe(false)
    expect(bigChange(900, 100)).toBe(false)        // large in %, trivial in rupees
  })
  it('a third up or down, and at least ₹1,000, is marked', () => {
    expect(bigChange(15000, 10000)).toBe(true)
    expect(bigChange(6000, 10000)).toBe(true)
    expect(bigChange(0, 4000)).toBe(true)
  })
})
