import { describe, expect, it } from 'vitest'
import { fitWithin, isShrinkable, shrunkName } from './shrink-image'

describe('isShrinkable', () => {
  it('takes still pictures that are big enough', () => {
    expect(isShrinkable('image/png', 2_000_000)).toBe(true)
    expect(isShrinkable('image/jpeg', 2_000_000)).toBe(true)
    expect(isShrinkable('image/heic', 2_000_000)).toBe(true)
  })
  it('leaves small pictures, animations, drawings and other files alone', () => {
    expect(isShrinkable('image/png', 120_000)).toBe(false)
    expect(isShrinkable('image/gif', 5_000_000)).toBe(false)
    expect(isShrinkable('image/svg+xml', 5_000_000)).toBe(false)
    expect(isShrinkable('application/pdf', 5_000_000)).toBe(false)
  })
})

describe('fitWithin', () => {
  it('scales a phone screenshot down by its long edge', () => {
    expect(fitWithin(1179, 2556)).toEqual({ width: 738, height: 1600 })
  })
  it('scales a landscape photo the same way', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 1600, height: 1200 })
  })
  it('never enlarges', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
  })
})

describe('shrunkName', () => {
  it('swaps the extension for the saved format', () => {
    expect(shrunkName('image.png', 'image/webp')).toBe('image.webp')
    expect(shrunkName('IMG_0012.HEIC', 'image/jpeg')).toBe('IMG_0012.jpg')
    expect(shrunkName('photo', 'image/webp')).toBe('photo.webp')
  })
  it('keeps the name for a format it does not know', () => {
    expect(shrunkName('image.png', 'image/png')).toBe('image.png')
  })
})
