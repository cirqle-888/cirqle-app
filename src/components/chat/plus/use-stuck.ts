'use client'

import { useEffect, type RefObject } from 'react'

/**
 * Marks a `position: sticky` element with `data-stuck` while it is stuck to
 * the top of its list (rows are passing under it), so it can turn solid then
 * and stay light the rest of the time. Written straight to the element:
 * scrolling re-renders nothing.
 */
export function useStuck(ref: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const el = ref.current
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return
    let root = el.parentElement
    while (root && !/auto|scroll/.test(getComputedStyle(root).overflowY)) root = root.parentElement
    if (!root) return
    // Sticky offsets count from inside the list's padding. The list's top edge
    // is moved down to one pixel past where this element sticks: once stuck,
    // it pokes above that line.
    const sticksAt = (parseFloat(getComputedStyle(root).paddingTop) || 0) + (parseFloat(getComputedStyle(el).top) || 0)
    const io = new IntersectionObserver(([entry]) => {
      el.toggleAttribute('data-stuck', entry.isIntersecting && !!entry.rootBounds && entry.boundingClientRect.top < entry.rootBounds.top)
    }, { root, rootMargin: `-${Math.max(0, Math.round(sticksAt)) + 1}px 0px 0px 0px`, threshold: [0, 1] })
    io.observe(el)
    return () => { io.disconnect(); el.removeAttribute('data-stuck') }
  }, [ref, enabled])
}
