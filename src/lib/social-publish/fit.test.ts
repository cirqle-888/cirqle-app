import { describe, expect, it } from 'vitest'
import { bestCropY, canFit45, cropRect, cutsDetail, fitHeight, fittedSize, rowDetail } from './fit'
import { planBatch } from './plan'

describe('fit to 4:5: the numbers', () => {
  it('is offered for 3:4 and 2:3, not for 4:5, square, wide or Story shapes', () => {
    expect(fitHeight(1080, 1440)).toBe(1350)
    expect(canFit45(1000, 1500)).toBe(true) // 2:3 cuts 16.7%
    for (const [w, h] of [[1080, 1350], [1080, 1080], [1200, 628], [1080, 1920], [1279, 1600], [null, null]] as [number | null, number | null][]) {
      expect(canFit45(w, h), `${w}x${h}`).toBe(false)
    }
  })

  it('places the crop from top (0) to bottom (1)', () => {
    expect(cropRect(1080, 1440, 0)).toEqual({ left: 0, top: 0, width: 1080, height: 1350 })
    expect(cropRect(1080, 1440, 0.5)).toEqual({ left: 0, top: 45, width: 1080, height: 1350 })
    expect(cropRect(1080, 1440, 1)).toEqual({ left: 0, top: 90, width: 1080, height: 1350 })
    expect(cropRect(1080, 1440, 7)).toEqual({ left: 0, top: 90, width: 1080, height: 1350 })
    expect(cropRect(1080, 1350, 0.5)).toBeNull()
    expect(fittedSize(1080, 1440, true)).toEqual({ width: 1080, height: 1350 })
    expect(fittedSize(1080, 1440, false)).toEqual({ width: 1080, height: 1440 })
  })

  it('cuts where the design is plainest', () => {
    // 100 rows: plain top 30, busy to the bottom edge. Keep 90: all 10 cut from the top.
    const rows = Array.from({ length: 100 }, (_, i) => (i < 30 ? 0 : 50))
    expect(bestCropY(rows, 90)).toBe(1)
    expect(cutsDetail(rows, 90, 1)).toBe(false)
    // Cutting from the bottom would eat the design, and says so.
    expect(cutsDetail(rows, 90, 0)).toBe(true)
    // Plain margins on both sides, wide enough: the even cut among the equal ones.
    expect(bestCropY(Array.from({ length: 100 }, (_, i) => (i < 30 || i >= 95 ? 0 : 50)), 90)).toBe(0.5)
    // Plain everywhere: the even cut.
    expect(bestCropY(new Array(100).fill(0), 90)).toBe(0.5)
    // Busy everywhere: the even cut, and a warning.
    const busy = new Array(100).fill(9)
    expect(bestCropY(busy, 90)).toBe(0.5)
    expect(cutsDetail(busy, 90, 0.5)).toBe(true)
  })

  it('scores a plain row 0 and a busy row high', () => {
    const w = 4, h = 2
    const px = new Uint8ClampedArray(w * h * 4)
    for (let x = 0; x < w; x++) { px.set([200, 200, 200, 255], x * 4); px.set(x % 2 ? [0, 0, 0, 255] : [255, 255, 255, 255], (w + x) * 4) }
    const [plain, busy] = rowDetail(px, w, h)
    expect(plain).toBe(0)
    expect(busy).toBeGreaterThan(100)
  })
})

describe('fit to 4:5 in the planner', () => {
  const accounts = [{ id: 'ig', platform: 'instagram' as const, label: '@shop' }, { id: 'fb', platform: 'facebook_page' as const, label: 'Shop' }]
  const media = [{ attachmentId: 'a1', kind: 'image' as const, width: 1080, height: 1440 }]
  const base = { at: null, timezone: 'Asia/Kolkata', caption: 'Hi', hashtags: '' }
  const plan = (fit?: Record<string, number>, targets = [{ accountId: 'ig', placement: 'feed' as const }, { accountId: 'fb', placement: 'feed' as const }, { accountId: 'ig', placement: 'story' as const }]) =>
    planBatch({ choice: { ...base, targets, fit }, accounts, media, flags: { facebookPageStories: false }, now: new Date('2027-01-01T00:00:00Z'), mode: 'publish_now' })

  it('without it, a 3:4 poster cannot be an Instagram post', () => {
    expect(plan().problems.map(p => p.accountId)).toEqual(['ig'])
  })

  it('with it, feed posts on both platforms carry the crop and the Story does not', () => {
    const p = plan({ a1: 0.8 })
    expect(p.problems).toEqual([])
    expect(p.deliveries.map(d => [d.accountId, d.placement, d.fit])).toEqual([
      ['ig', 'feed', { a1: 0.8 }], ['fb', 'feed', { a1: 0.8 }], ['ig', 'story', null],
    ])
  })

  it('ignores a fit for a picture that does not need one or is too tall for it', () => {
    const p = planBatch({ choice: { ...base, targets: [{ accountId: 'fb', placement: 'feed' }], fit: { a1: 0.5 } }, accounts, media: [{ attachmentId: 'a1', kind: 'image', width: 1080, height: 1350 }], flags: { facebookPageStories: false }, now: new Date(), mode: 'publish_now' })
    expect(p.deliveries[0].fit).toBeNull()
    const tall = planBatch({ choice: { ...base, targets: [{ accountId: 'ig', placement: 'feed' }], fit: { a1: 0.5 } }, accounts, media: [{ attachmentId: 'a1', kind: 'image', width: 1080, height: 1920 }], flags: { facebookPageStories: false }, now: new Date(), mode: 'publish_now' })
    expect(tall.problems).toHaveLength(1)
  })
})
