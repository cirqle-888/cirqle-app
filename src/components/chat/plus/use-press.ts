'use client'

import { useRef, useState } from 'react'

const HOLD_MS = 420
const SWIPE_TRIGGER = 56
const SWIPE_MAX = 72
/** A trackpad or Magic Mouse swipe arrives as horizontal wheel events: this much sideways scroll, within one gesture, replies. */
const WHEEL_TRIGGER = 140
const WHEEL_GESTURE_GAP_MS = 250
const WHEEL_COOLDOWN_MS = 900

/**
 * Touch gestures for a message row: press and hold opens the menu, a sideways
 * swipe does what the person chose for that direction (reply, forward…), two quick taps give a heart. A finger that moves is scrolling, not holding — so vertical movement
 * cancels both, and a swipe only starts once it is clearly sideways.
 */
export function useMessageGestures({ onHold, onSwipeRight, onSwipeLeft, onDoubleTap }: {
  onHold?: (point: { x: number; y: number }) => void
  /** Finger moving left to right (the row follows it). */
  onSwipeRight?: () => void
  /** Finger moving right to left. */
  onSwipeLeft?: () => void
  /** Two quick taps on the same spot — the heart, as on Instagram. */
  onDoubleTap?: () => void
}) {
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** After a hold, 'held' lingers for the click that follows; this takes it back to idle. */
  const unhold = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mode = useRef<'idle' | 'swipe' | 'scroll' | 'held'>('idle')
  const [dx, setDx] = useState(0)
  const dxRef = useRef(0)
  const wheel = useRef<{ sum: number; last: number; firedAt: number; settle: ReturnType<typeof setTimeout> | null }>({ sum: 0, last: 0, firedAt: 0, settle: null })

  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }

  return {
    /** Sideways offset while a swipe is in progress (negative = leftwards): the row follows the finger. */
    dx,
    /** True right after a hold fired — lets the row ignore the click that follows. */
    wasHeld: () => mode.current === 'held',
    handlers: {
      onTouchStart: (e: React.TouchEvent) => {
        // A second finger: whatever was pending is off. Without this the hold
        // timer kept running under a two-finger pinch or scroll.
        clear()
        if (e.touches.length !== 1) return
        // A new gesture inside the moment after a hold must not be reset to
        // idle part-way through by the timer that was left from the hold.
        if (unhold.current) { clearTimeout(unhold.current); unhold.current = null }
        const t = e.touches[0]
        start.current = { x: t.clientX, y: t.clientY }
        mode.current = 'idle'
        if (onHold) {
          timer.current = setTimeout(() => {
            if (mode.current !== 'idle' || !start.current) return
            mode.current = 'held'
            // iOS may have begun selecting the word under the finger: drop it, or its
            // Copy / Look Up / Translate bar would sit on top of our menu.
            try { window.getSelection()?.removeAllRanges() } catch { /* nothing selected */ }
            try { navigator.vibrate?.(12) } catch { /* not supported */ }
            onHold(start.current)
          }, HOLD_MS)
        }
      },
      onTouchMove: (e: React.TouchEvent) => {
        if (!start.current || mode.current === 'held' || mode.current === 'scroll') return
        const t = e.touches[0]
        const mx = t.clientX - start.current.x, my = t.clientY - start.current.y
        if (mode.current === 'idle') {
          // A finger that moves is not holding: the hold is off from the first
          // few pixels, so a slow, deliberate swipe never turns into the menu.
          if (Math.abs(mx) > 6 || Math.abs(my) > 6) clear()
          if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { mode.current = 'scroll'; return }
          const wanted = mx > 0 ? onSwipeRight : onSwipeLeft
          if (Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my) * 1.5 && wanted) mode.current = 'swipe'
        }
        if (mode.current === 'swipe') {
          dxRef.current = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, mx))
          setDx(dxRef.current)
        }
      },
      onTouchEnd: () => {
        clear()
        if (mode.current === 'swipe' && Math.abs(dxRef.current) >= SWIPE_TRIGGER) {
          try { navigator.vibrate?.(8) } catch { /* not supported */ }
          if (dxRef.current > 0) onSwipeRight?.(); else onSwipeLeft?.()
        }
        // A tap that neither moved nor held: is it the second of a pair?
        if (mode.current === 'idle' && start.current && onDoubleTap) {
          const now = Date.now(), prev = lastTap.current, here = start.current
          if (prev && now - prev.at < 320 && Math.abs(prev.x - here.x) < 28 && Math.abs(prev.y - here.y) < 28) {
            lastTap.current = null
            try { navigator.vibrate?.(8) } catch { /* not supported */ }
            onDoubleTap()
          } else lastTap.current = { at: now, x: here.x, y: here.y }
        }
        dxRef.current = 0
        setDx(0)
        start.current = null
        // Leave 'held' set for the click that follows, then reset.
        if (mode.current === 'held') unhold.current = setTimeout(() => { mode.current = 'idle'; unhold.current = null }, 350)
        else mode.current = 'idle'
      },
      onTouchCancel: () => { clear(); dxRef.current = 0; setDx(0); start.current = null; mode.current = 'idle' },
      /**
       * Two-finger swipe on a trackpad, or one finger across a Magic Mouse: the
       * browser sends it as sideways wheel events. Sideways scroll adds up
       * within one gesture; past the threshold the row replies, once, and the
       * inertia that follows is ignored.
       */
      onWheel: (e: React.WheelEvent) => {
        if (!onSwipeRight && !onSwipeLeft) return
        if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 2) return
        const w = wheel.current
        const now = Date.now()
        if (now - w.last > WHEEL_GESTURE_GAP_MS) w.sum = 0
        w.last = now
        if (now - w.firedAt < WHEEL_COOLDOWN_MS) return
        w.sum += e.deltaX
        const shown = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, -w.sum / 2))
        dxRef.current = shown
        setDx(shown)
        if (w.settle) clearTimeout(w.settle)
        w.settle = setTimeout(() => { w.sum = 0; dxRef.current = 0; setDx(0) }, WHEEL_GESTURE_GAP_MS)
        if (Math.abs(w.sum) >= WHEEL_TRIGGER) {
          // Wheel deltaX is positive when the content moves left, i.e. the finger went right to left.
          const fire = w.sum > 0 ? onSwipeLeft : onSwipeRight
          w.firedAt = now
          w.sum = 0
          fire?.()
        }
      },
    },
  }
}
