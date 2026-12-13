import { describe, it, expect } from 'vitest'
import { inr, formatCompact } from './currency'

describe('inr', () => {
  it('shows whole rupees by default, Indian grouping', () => {
    expect(inr(123456.5)).toBe('₹1,23,457')
    expect(inr(0)).toBe('₹0')
  })
  it('shows decimals when asked', () => {
    expect(inr(27499.5, 2)).toBe('₹27,499.50')
  })
  it('puts the minus before the rupee sign, and never shows -₹0', () => {
    expect(inr(-500)).toBe('-₹500')
    expect(inr(-0.3)).toBe('₹0')
  })
  it('treats null, undefined and NaN as zero', () => {
    expect(inr(null)).toBe('₹0')
    expect(inr(undefined)).toBe('₹0')
    expect(inr(Number.NaN)).toBe('₹0')
  })
})

describe('formatCompact', () => {
  it('compacts negative amounts too', () => {
    expect(formatCompact(150000)).toBe('₹1.50L')
    expect(formatCompact(-150000)).toBe('-₹1.50L')
    expect(formatCompact(-2500)).toBe('-₹2.50K')
    expect(formatCompact(-12)).toBe('-₹12.00')
  })
})
