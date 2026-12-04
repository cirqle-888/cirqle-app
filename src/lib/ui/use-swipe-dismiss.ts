'use client'

import { useCallback, useEffect, useRef, type RefObject } from 'react'

/** How far down, or how fast, a sheet must be pulled to close on release. */
export function shouldDismiss(dy: number, ms: number, height: number): boolean {
  if (dy <= 0) return false
  const speed = dy / Math.max(1, ms)              // px per ms
  return dy > Math.min(140, Math.max(70, height * 0.25)) || (speed > 0.5 && dy > 30)
}

function fadeAll(refs: RefObject<HTMLElement | null>[], transition: string, opacity: string) {
  for (const r of refs) {
    const f = r.current
    if (f) { f.style.animation = 'none'; f.style.transition = transition; f.style.opacity = opacity }
  }
}

const OUT = 'transform 200ms cubic-bezier(0.4, 0, 1, 1)'
const BACK = 'transform 280ms cubic-bezier(0.2, 0.9, 0.25, 1.1)'

/** A scrolled-down list inside the sheet takes the drag first, as on iOS. */
function scrolledWithin(sheet: HTMLElement, target: EventTarget | null): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== sheet.parentElement; el = el.parentElement) {
    if (el instanceof HTMLElement && el.scrollTop > 0) {
      const oy = getComputedStyle(el).overflowY
      if (oy === 'auto' || oy === 'scroll') return true
    }
    if (el === sheet) break
  }
  return false
}

/**
 * Pull a bottom sheet down to close it, like a native iOS or Android sheet.
 * The sheet follows the finger, and on release either slides away (then
 * `onDismiss`) or springs back. A list inside that is scrolled down scrolls
 * first; a drag that starts upward is left alone for scrolling; sliders and
 * text fields are never dragged.
 *
 * `fade`: elements (the backdrop, a floating reaction pill) that fade out as
 * the sheet is pulled down.
 * Returns `close()`: the same slide-away, for a tap on the backdrop.
 */
export function useSwipeDismiss(
  ref: RefObject<HTMLElement | null>,
  onDismiss: () => void,
  { enabled = true, fade = [] }: { enabled?: boolean; fade?: RefObject<HTMLElement | null>[] } = {},
) {
  const fadeRef = useRef(fade)
  useEffect(() => { fadeRef.current = fade })
  const setFade = (transition: string, opacity: string) => fadeAll(fadeRef.current, transition, opacity)
  const onDismissRef = useRef(onDismiss)
  useEffect(() => { onDismissRef.current = onDismiss }, [onDismiss])
  const closing = useRef(false)

  const slideAway = useCallback(() => {
    const el = ref.current
    if (!el || closing.current) return
    closing.current = true
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduce) { onDismissRef.current(); return }
    el.style.animation = 'none'
    el.style.transition = OUT
    el.style.transform = `translateY(${el.offsetHeight + 24}px)`
    setFade('opacity 200ms ease-in', '0')
    window.setTimeout(() => onDismissRef.current(), 190)
  }, [ref])

  useEffect(() => {
    const el = ref.current
    if (!enabled || !el) return
    closing.current = false   // a sheet kept mounted by its parent opens again
    let start: { x: number; y: number; t: number } | null = null
    let dragging = false
    let dy = 0

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || closing.current) { start = null; return }
      const t = e.target as Element | null
      if (t?.closest?.('input, textarea, select, [contenteditable="true"], [role="slider"], [data-no-swipe]')) { start = null; return }
      if (scrolledWithin(el, e.target)) { start = null; return }
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now() }
      dragging = false; dy = 0
    }
    const onMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 1) return
      const ddy = e.touches[0].clientY - start.y
      const ddx = e.touches[0].clientX - start.x
      if (!dragging) {
        if (Math.abs(ddy) < 8 && Math.abs(ddx) < 8) return
        // Upward or sideways first: it is a scroll or a swipe, not a pull.
        if (ddy <= 0 || Math.abs(ddx) > Math.abs(ddy)) { start = null; return }
        dragging = true
        start = { ...start, y: e.touches[0].clientY, t: performance.now() }
        el.style.animation = 'none'
        el.style.transition = 'none'
      }
      e.preventDefault()
      dy = Math.max(0, e.touches[0].clientY - start.y)
      el.style.transform = `translateY(${dy}px)`
      setFade('none', String(Math.max(0.2, 1 - dy / Math.max(1, el.offsetHeight))))
    }
    const onEnd = () => {
      if (!start) return
      const was = dragging, ms = performance.now() - start.t
      start = null; dragging = false
      if (!was) return
      // The tap that ends a drag must not also press a button under the finger.
      const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
      el.addEventListener('click', swallow, { capture: true, once: true })
      window.setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 350)
      if (shouldDismiss(dy, ms, el.offsetHeight)) { slideAway(); return }
      el.style.transition = BACK
      el.style.transform = ''
      setFade('opacity 280ms ease-out', '')
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [ref, enabled, slideAway])

  return slideAway
}
