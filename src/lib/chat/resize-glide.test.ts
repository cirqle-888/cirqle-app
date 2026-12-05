import { describe, expect, it } from 'vitest'
import { GLIDE_MIN, glidePlan } from './resize-glide'

describe('glidePlan', () => {
  it('leaves small height changes alone', () => {
    expect(glidePlan(GLIDE_MIN - 1, GLIDE_MIN - 1)).toBeNull()
    expect(glidePlan(-40, -40)).toBeNull()
    expect(glidePlan(0, 0)).toBeNull()
  })

  it('keyboard opens on a full chat: messages and the typing box rise together', () => {
    expect(glidePlan(300, 300)).toEqual({ content: 300, list: 0, below: 300 })
  })

  it('keyboard opens on a short chat: only what actually moved slides', () => {
    expect(glidePlan(300, 0)).toEqual({ content: 0, list: 0, below: 300 })
    expect(glidePlan(300, 90)).toEqual({ content: 90, list: 0, below: 300 })
  })

  it('keyboard closes: the list and the typing box drop together', () => {
    expect(glidePlan(-300, -300)).toEqual({ content: 0, list: -300, below: -300 })
  })

  it('keyboard closes near the top of a chat: the list moves only as far as it scrolled', () => {
    expect(glidePlan(-300, -120)).toEqual({ content: 0, list: -120, below: -300 })
    expect(glidePlan(-300, 0)).toEqual({ content: 0, list: 0, below: -300 })
  })

  it('never slides further than the height changed, or the wrong way', () => {
    expect(glidePlan(300, 900)).toEqual({ content: 300, list: 0, below: 300 })
    expect(glidePlan(300, -50)).toEqual({ content: 0, list: 0, below: 300 })
    expect(glidePlan(-300, 50)).toEqual({ content: 0, list: 0, below: -300 })
  })

  it('ignores nonsense', () => {
    expect(glidePlan(Number.NaN, 0)).toBeNull()
    expect(glidePlan(300, Number.POSITIVE_INFINITY)).toBeNull()
  })
})
