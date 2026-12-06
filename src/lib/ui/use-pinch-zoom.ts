'use client'

import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from 'react'

export const MAX_ZOOM = 5
export const DOUBLE_TAP_ZOOM = 2.5
const DOUBLE_TAP_MS = 300
/** Two taps further apart than this are two taps, not a double tap. */
const DOUBLE_TAP_SLOP = 40

/** How big the picture is drawn and how far it has been moved, in screen pixels. */
export interface ZoomState { s: number; x: number; y: number }

const FIT: ZoomState = { s: 1, x: 0, y: 0 }

/** Keep the zoom in range and the picture from being dragged off its own frame. */
export function clampZoom(at: ZoomState, width: number, height: number): ZoomState {
  const s = Math.min(MAX_ZOOM, Math.max(1, at.s))
  if (s <= 1.02) return { ...FIT }
  const maxX = (width * (s - 1)) / 2, maxY = (height * (s - 1)) / 2
  return { s, x: Math.min(maxX, Math.max(-maxX, at.x)) || 0, y: Math.min(maxY, Math.max(-maxY, at.y)) || 0 }
}

/**
 * A double tap: zoom in on the spot that was tapped, or back out to fit when
 * already zoomed. `tap` is measured from the middle of the picture as it sits
 * unzoomed; the tapped spot stays under the finger as far as the edges allow.
 */
export function doubleTapZoom(at: ZoomState, tap: { x: number; y: number }, width: number, height: number): ZoomState {
  if (at.s > 1) return { ...FIT }
  const s = DOUBLE_TAP_ZOOM
  return clampZoom({ s, x: tap.x * (1 - s), y: tap.y * (1 - s) }, width, height)
}

/**
 * Pinch, double tap (or double click) and drag for a picture, the way a
 * phone's own gallery works. Spread the returned handlers on the element and
 * give it `ref`; it needs `touch-action: none`.
 *
 * The transform is written straight to the element while fingers are down (no
 * render per move); it follows the fingers 1:1 and only the settle after
 * letting go is animated. `onZoomChange` tells the owner when the picture is
 * zoomed, so it can stop its own swipes (next picture, pull down to close).
 */
export function usePinchZoom<T extends HTMLElement>(onZoomChange?: (zoomed: boolean) => void) {
  const ref = useRef<T>(null)
  const at = useRef<ZoomState>({ ...FIT })
  const g = useRef({ dist: 0, s: 1, x: 0, y: 0, px: 0, py: 0, moved: false, lastTap: 0, tapX: 0, tapY: 0, lastTouch: 0 })
  const told = useRef(false)
  const onZoom = useRef(onZoomChange)
  useEffect(() => { onZoom.current = onZoomChange })
  const stopMouse = useRef<(() => void) | null>(null)
  useEffect(() => () => stopMouse.current?.(), [])

  const tell = () => {
    const zoomed = at.current.s > 1
    if (zoomed === told.current) return
    told.current = zoomed
    onZoom.current?.(zoomed)
  }
  const apply = (animate: boolean) => {
    const el = ref.current
    if (!el) return
    const { s, x, y } = at.current
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.style.transition = animate && !reduce ? 'transform 220ms cubic-bezier(0.32, 0.72, 0, 1)' : 'none'
    el.style.transform = s === 1 && x === 0 && y === 0 ? '' : `translate3d(${x}px, ${y}px, 0) scale(${s})`
    el.style.cursor = s > 1 ? 'grab' : 'zoom-in'
    tell()
  }
  const settle = () => {
    const el = ref.current
    if (!el) return
    at.current = clampZoom(at.current, el.offsetWidth, el.offsetHeight)
    apply(true)
  }
  /** Zoom in on a point of the screen, or back out. */
  const toggleAt = (clientX: number, clientY: number) => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    // The middle of the picture as it sits unzoomed: its drawn middle, less how far it was moved.
    const cx = r.left + r.width / 2 - at.current.x, cy = r.top + r.height / 2 - at.current.y
    at.current = doubleTapZoom(at.current, { x: clientX - cx, y: clientY - cy }, el.offsetWidth, el.offsetHeight)
    apply(true)
  }
  const span = (e: ReactTouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY)

  const handlers = {
    onTouchStart: (e: ReactTouchEvent) => {
      const t = at.current
      if (e.touches.length === 2) {
        g.current = { ...g.current, dist: span(e), s: t.s, moved: true }
      } else if (e.touches.length === 1) {
        g.current = { ...g.current, px: e.touches[0].clientX, py: e.touches[0].clientY, x: t.x, y: t.y, moved: false }
      }
    },
    onTouchMove: (e: ReactTouchEvent) => {
      const t = at.current, start = g.current
      if (e.touches.length === 2 && start.dist > 0) {
        t.s = Math.min(MAX_ZOOM, Math.max(0.8, start.s * (span(e) / start.dist)))
        apply(false)
      } else if (e.touches.length === 1) {
        const dx = e.touches[0].clientX - start.px, dy = e.touches[0].clientY - start.py
        if (Math.abs(dx) + Math.abs(dy) > 6) start.moved = true
        if (t.s <= 1) return
        t.x = start.x + dx
        t.y = start.y + dy
        apply(false)
      }
    },
    onTouchEnd: (e: ReactTouchEvent) => {
      const t = at.current, start = g.current
      if (e.touches.length === 1) {
        // One finger of a pinch lifted: carry on as a drag from here.
        g.current = { ...start, dist: 0, px: e.touches[0].clientX, py: e.touches[0].clientY, x: t.x, y: t.y }
        return
      }
      if (e.touches.length > 0) return
      start.dist = 0
      const now = Date.now()
      start.lastTouch = now
      const up = e.changedTouches[0]
      if (!start.moved && up) {
        const near = Math.hypot(up.clientX - start.tapX, up.clientY - start.tapY) < DOUBLE_TAP_SLOP
        if (now - start.lastTap < DOUBLE_TAP_MS && near) {
          start.lastTap = 0
          toggleAt(up.clientX, up.clientY)
          return
        }
        start.lastTap = now; start.tapX = up.clientX; start.tapY = up.clientY
      }
      settle()
    },
    onDoubleClick: (e: ReactMouseEvent) => {
      // A double tap was already handled as touches; the browser's own double click follows it.
      if (Date.now() - g.current.lastTouch < 700) return
      toggleAt(e.clientX, e.clientY)
    },
    /** With a mouse: drag a zoomed picture around. */
    onMouseDown: (e: ReactMouseEvent) => {
      if (e.button !== 0 || at.current.s <= 1) return
      e.preventDefault()
      const from = { px: e.clientX, py: e.clientY, x: at.current.x, y: at.current.y }
      let dragged = false
      const move = (ev: MouseEvent) => {
        if (Math.abs(ev.clientX - from.px) + Math.abs(ev.clientY - from.py) > 4) dragged = true
        at.current.x = from.x + ev.clientX - from.px
        at.current.y = from.y + ev.clientY - from.py
        apply(false)
        if (ref.current) ref.current.style.cursor = 'grabbing'
      }
      const stop = () => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', stop)
        stopMouse.current = null
        settle()
        if (!dragged) return
        // The click that ends a drag must not close the preview behind the picture.
        const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
        window.addEventListener('click', swallow, { capture: true, once: true })
        window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 300)
      }
      stopMouse.current?.()
      stopMouse.current = stop
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', stop)
    },
  }

  return { ref, handlers }
}
