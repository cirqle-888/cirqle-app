'use client'

import { useEffect, type RefObject } from 'react'

/** How far the finger must travel down before the keyboard goes. */
export const HIDE_AFTER_PX = 12

/** Is this a downward drag, far enough and more down than sideways? */
export function isDownDrag(dx: number, dy: number): boolean {
  return dy > HIDE_AFTER_PX && dy > Math.abs(dx)
}

/**
 * Drag the message list down and the keyboard goes away, as in WhatsApp: a
 * keyboard opened by accident (or no longer needed) closes with the same
 * gesture that scrolls back through the chat. Only the message box outside
 * the list is let go; a message being edited inside the list keeps its focus.
 * `key` re-attaches when the list element changes (another chat opens).
 */
export function useDragHidesKeyboard(ref: RefObject<HTMLElement | null>, key?: unknown) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let start: { x: number; y: number } | null = null
    const onStart = (e: TouchEvent) => {
      start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null
    }
    const onMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 1) return
      if (!isDownDrag(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y)) return
      start = null
      const a = document.activeElement
      if (a instanceof HTMLElement && !el.contains(a) && a.matches('textarea, input, [contenteditable="true"]')) a.blur()
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
    }
  }, [ref, key])
}
