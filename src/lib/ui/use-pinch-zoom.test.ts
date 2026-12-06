import { describe, expect, it } from 'vitest'
import { clampZoom, doubleTapZoom, DOUBLE_TAP_ZOOM, MAX_ZOOM } from './use-pinch-zoom'

describe('doubleTapZoom', () => {
  it('zooms in on the middle when the middle is tapped', () => {
    expect(doubleTapZoom({ s: 1, x: 0, y: 0 }, { x: 0, y: 0 }, 300, 400)).toEqual({ s: DOUBLE_TAP_ZOOM, x: 0, y: 0 })
  })

  it('keeps the tapped spot under the finger', () => {
    const tap = { x: 60, y: -80 }
    const z = doubleTapZoom({ s: 1, x: 0, y: 0 }, tap, 300, 400)
    // Where the tapped spot is drawn after zooming: moved + scaled offset.
    expect(z.x + z.s * tap.x).toBeCloseTo(tap.x)
    expect(z.y + z.s * tap.y).toBeCloseTo(tap.y)
  })

  it('does not pull the edge of the picture into the frame for a tap in a corner', () => {
    const z = doubleTapZoom({ s: 1, x: 0, y: 0 }, { x: 150, y: 200 }, 300, 400)
    expect(z.x).toBe(-(300 * (z.s - 1)) / 2)
    expect(z.y).toBe(-(400 * (z.s - 1)) / 2)
  })

  it('zooms back out to fit when already zoomed', () => {
    expect(doubleTapZoom({ s: 3, x: 40, y: -20 }, { x: 10, y: 10 }, 300, 400)).toEqual({ s: 1, x: 0, y: 0 })
  })
})

describe('clampZoom', () => {
  it('snaps a pinch below fit back to fit', () => {
    expect(clampZoom({ s: 0.8, x: 30, y: 30 }, 300, 400)).toEqual({ s: 1, x: 0, y: 0 })
  })

  it('caps the zoom and the drag', () => {
    const z = clampZoom({ s: 9, x: 9999, y: -9999 }, 300, 400)
    expect(z.s).toBe(MAX_ZOOM)
    expect(z.x).toBe((300 * (MAX_ZOOM - 1)) / 2)
    expect(z.y).toBe(-(400 * (MAX_ZOOM - 1)) / 2)
  })
})
