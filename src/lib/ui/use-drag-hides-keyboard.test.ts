import { describe, expect, it } from 'vitest'
import { isDownDrag, HIDE_AFTER_PX } from './use-drag-hides-keyboard'

describe('isDownDrag', () => {
  it('hides on a clear downward drag', () => {
    expect(isDownDrag(0, HIDE_AFTER_PX + 1)).toBe(true)
    expect(isDownDrag(5, 40)).toBe(true)
  })
  it('ignores small, upward and sideways moves', () => {
    expect(isDownDrag(0, HIDE_AFTER_PX)).toBe(false)
    expect(isDownDrag(0, -40)).toBe(false)
    expect(isDownDrag(60, 20)).toBe(false)
  })
})
