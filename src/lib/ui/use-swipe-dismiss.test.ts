import { describe, expect, it } from 'vitest'
import { shouldDismiss } from './use-swipe-dismiss'

describe('shouldDismiss', () => {
  it('never closes on an upward or zero pull', () => {
    expect(shouldDismiss(0, 100, 400)).toBe(false)
    expect(shouldDismiss(-200, 100, 400)).toBe(false)
  })
  it('closes past a quarter of the sheet, bounded to 70–140px', () => {
    expect(shouldDismiss(90, 1000, 300)).toBe(true)    // 25% of 300 = 75
    expect(shouldDismiss(60, 1000, 300)).toBe(false)
    expect(shouldDismiss(65, 1000, 120)).toBe(false)   // floor of 70
    expect(shouldDismiss(150, 1000, 900)).toBe(true)   // cap of 140
  })
  it('closes on a quick flick even when short', () => {
    expect(shouldDismiss(40, 50, 600)).toBe(true)
    expect(shouldDismiss(20, 10, 600)).toBe(false)
  })
})
