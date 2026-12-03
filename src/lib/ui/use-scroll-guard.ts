'use client'

import { useEffect, type RefObject } from 'react'

/**
 * Stops a popup from scrolling the page behind it.
 *
 * The app shell never scrolls the document: `#main-content` (and, in chat, the
 * message list) are the scroll containers. So `body { overflow: hidden }` does
 * nothing, and a touch or wheel that starts on a backdrop, or runs past the end
 * of a sheet's own list, chains straight through to the page underneath. That
 * is the "sometimes the popup scrolls, sometimes the page behind it scrolls"
 * bug on the phone.
 *
 * Attach this to the overlay's root (the fixed, full-screen element). It lets a
 * gesture through only when it lands inside a scrollable descendant of the
 * overlay that can still move in that direction; everything else is swallowed.
 * Listeners are non-passive on purpose: that is what makes preventDefault work
 * for touch scrolling.
 */
export function useScrollGuard(ref: RefObject<HTMLElement | null>, active = true) {
  useEffect(() => {
    if (!active) return
    const root = ref.current
    if (!root) return

    let startY = 0
    let startX = 0

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      startY = e.touches[0].clientY
      startX = e.touches[0].clientX
    }

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const dy = startY - e.touches[0].clientY
      const dx = startX - e.touches[0].clientX
      if (!canScrollWithin(root, e.target, dx, dy)) e.preventDefault()
    }

    const onWheel = (e: WheelEvent) => {
      if (!canScrollWithin(root, e.target, e.deltaX, e.deltaY)) e.preventDefault()
    }

    root.addEventListener('touchstart', onTouchStart, { passive: true })
    root.addEventListener('touchmove', onTouchMove, { passive: false })
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      root.removeEventListener('touchstart', onTouchStart)
      root.removeEventListener('touchmove', onTouchMove)
      root.removeEventListener('wheel', onWheel)
    }
  }, [ref, active])
}

/**
 * True when some scrollable element between `target` and `root` (inclusive of
 * root) can still move by (dx, dy). Horizontal gestures are allowed through to
 * horizontal scrollers (chips, galleries) the same way.
 */
function canScrollWithin(root: HTMLElement, target: EventTarget | null, dx: number, dy: number): boolean {
  let el = target instanceof Element ? target : null
  const vertical = Math.abs(dy) >= Math.abs(dx)
  while (el && root.contains(el)) {
    if (el instanceof HTMLElement) {
      // Native controls that scroll their own content (textarea, select lists)
      // and anything marked as its own scroller are left alone.
      const style = getComputedStyle(el)
      const oy = style.overflowY
      const ox = style.overflowX
      if (vertical && (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
        if (dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true
        if (dy < 0 && el.scrollTop > 0) return true
      }
      if (!vertical && (ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        if (dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true
        if (dx < 0 && el.scrollLeft > 0) return true
      }
      if (el.tagName === 'TEXTAREA' && el.scrollHeight > el.clientHeight + 1) return true
    }
    if (el === root) break
    el = el.parentElement
  }
  return false
}
