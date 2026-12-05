'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GLIDE_EASE, GLIDE_MS, glidePlan } from '@/lib/chat/resize-glide'

interface Row { id: string; senderId: string | null }

/** Closer to the bottom than this counts as "at the bottom". */
const NEAR_BOTTOM = 80
/** Where the "new messages" line lands: this far down the list, so the unread ones show beneath it. */
const MARKER_FROM_TOP = 0.3

/**
 * Scrolling for a message list, the way a messenger does it:
 *   · opening a chat lands on the "new messages" line, or the bottom, and
 *     STAYS there while the chat finishes arriving: pictures and link
 *     previews that load a moment later, the fresh copy replacing a cached
 *     one, the "new messages" line turning up after the first paint
 *   · only the person's own scrolling lets go of that place
 *   · a new message scrolls down only if you were already at the bottom (or
 *     sent it yourself); otherwise a "new messages" button counts them
 *   · the list getting shorter (the keyboard opening, the typing box growing)
 *     keeps the same last message in view instead of hiding it, and a
 *     keyboard-sized change slides there instead of landing in one frame
 *   · older messages loading at the top never move what you are reading
 *     (the scroller must set overflow-anchor: none — this hook does the
 *     correction itself, so every browser behaves the same, Safari included)
 */
export function useChatScroll({ conversationId, rows, meId, markerId, onReachTop }: {
  conversationId: string | null
  rows: readonly Row[]
  meId: string
  /** DOM id of the "new messages" line, when there is one for this open. */
  markerId: string | null
  onReachTop: () => void
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const topRef = useRef<HTMLDivElement | null>(null)
  /** Pinned to the bottom: new content keeps the latest message in view. */
  const atBottom = useRef(true)
  /** Parked on the "new messages" line until the person scrolls. */
  const onMarker = useRef(false)
  /** The person has scrolled this chat themselves since it was opened. */
  const touched = useRef(false)
  /** A finger is on the list right now: whatever moves, the person is moving it. */
  const fingerDown = useRef(false)
  const markerIdRef = useRef(markerId)
  const lastTop = useRef(0)
  const lastViewport = useRef(0)
  /** An animated trip to the bottom is under way until this time. */
  const glideUntil = useRef(0)
  const prev = useRef({ conv: null as string | null, first: null as string | null, last: null as string | null, len: 0, height: 0, marker: null as string | null })
  const [newBelow, setNewBelow] = useState(0)
  const [showJump, setShowJump] = useState(false)

  useEffect(() => { markerIdRef.current = markerId }, [markerId])

  const pinBottom = useCallback((el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
    atBottom.current = true
    onMarker.current = false
  }, [])

  /** Put the "new messages" line in view. False when there is no line to go to. */
  const goToMarker = useCallback((el: HTMLDivElement, id: string | null): boolean => {
    const marker = id ? document.getElementById(id) : null
    if (!marker || !el.contains(marker)) return false
    const offset = marker.getBoundingClientRect().top - el.getBoundingClientRect().top
    el.scrollTop += offset - el.clientHeight * MARKER_FROM_TOP
    lastTop.current = el.scrollTop
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
    onMarker.current = !atBottom.current
    return true
  }, [])

  const toBottom = useCallback((smooth = false) => {
    const el = scrollerRef.current
    if (!el) return
    // Animate only a short hop; a long way back just lands there.
    const far = el.scrollHeight - el.scrollTop - el.clientHeight > 2500
    const glide = smooth && !far
    if (glide) glideUntil.current = performance.now() + 700
    el.scrollTo({ top: el.scrollHeight, behavior: glide ? 'smooth' : 'auto' })
    atBottom.current = true
    onMarker.current = false
    setNewBelow(0)
    setShowJump(false)
  }, [])

  useLayoutEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const p = prev.current
    const first = rows[0]?.id ?? null, last = rows[rows.length - 1]?.id ?? null
    const opened = p.conv !== conversationId || (p.len === 0 && rows.length > 0)
    if (p.conv !== conversationId) { touched.current = false; onMarker.current = false }

    if (opened) {
      if (!(rows.length && goToMarker(el, markerId))) pinBottom(el)
      // Deferred: no state change in the layout pass itself.
      queueMicrotask(() => { setNewBelow(0); setShowJump(!atBottom.current) })
    } else if (markerId && markerId !== p.marker && !touched.current && goToMarker(el, markerId)) {
      // The line was worked out after the chat was already on screen (opened
      // from its remembered copy): go to it, unless the person has moved.
      queueMicrotask(() => setShowJump(!atBottom.current))
    } else if (first !== p.first && last === p.last && rows.length > p.len) {
      // Older messages arrived above: stay on the message being read.
      el.scrollTop += el.scrollHeight - p.height
      lastTop.current = el.scrollTop
    } else if (last !== p.last && rows.length >= p.len) {
      const added = rows.slice(Math.max(0, p.len - 1)).filter(r => r.id !== p.last)
      const mine = rows[rows.length - 1]?.senderId === meId
      if (mine || atBottom.current) {
        // Instant, not animated: an animated scroll can be cut short (a hidden
        // tab, a second message arriving mid-way) and leave you above the bottom.
        pinBottom(el)
      } else if (!onMarker.current) {
        const fromOthers = added.filter(r => r.senderId !== meId).length
        if (fromOthers) queueMicrotask(() => { setNewBelow(n => n + fromOthers); setShowJump(true) })
      }
    }
    // The line counts as dealt with only once it is really on the page: its id
    // can be known a render before the message it sits above has arrived.
    const markerShown = markerId && document.getElementById(markerId) ? markerId : null
    prev.current = { conv: conversationId, first, last, len: rows.length, height: el.scrollHeight, marker: markerShown }
  }, [rows, conversationId, markerId, meId, goToMarker, pinBottom])

  // Content that grows after layout (pictures, link previews) and a list that
  // changes height (the keyboard, the typing box) keep the place being held.
  useEffect(() => {
    const content = contentRef.current, el = scrollerRef.current
    if (!content || !el || typeof ResizeObserver === 'undefined') return
    lastViewport.current = el.clientHeight
    const grown = new ResizeObserver(() => {
      if (onMarker.current) goToMarker(el, markerIdRef.current)
      else if (atBottom.current) pinBottom(el)
      prev.current.height = el.scrollHeight
    })
    grown.observe(content)
    // The slides in flight; a second change (the keyboard closed again) replaces them.
    let gliding: Animation[] = []
    const frame = el.parentElement
    const stopGlide = () => {
      for (const a of gliding) a.cancel()
      gliding = []
      if (frame) frame.style.overflow = ''
    }
    /**
     * The place is already kept (the scroll position below); this only makes
     * the trip there visible. Transforms on the compositor, started in the
     * same frame as the change, so nothing is delayed and nothing is laid out.
     */
    const glide = (shrink: number, scrolled: number) => {
      const plan = glidePlan(shrink, scrolled)
      if (!plan || typeof el.animate !== 'function') return
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
      stopGlide()
      const timing = { duration: GLIDE_MS, easing: GLIDE_EASE }
      const from = (px: number) => [{ transform: `translateY(${px}px)` }, { transform: 'translateY(0)' }]
      if (plan.content) {
        // While the messages sit below their place the list can scroll that much
        // further; nothing may read that as "no longer at the bottom" and chase it.
        glideUntil.current = performance.now() + GLIDE_MS + 80
        gliding.push(content.animate(from(plan.content), timing))
      }
      if (plan.list && frame) {
        // The list starts above its place; its frame cuts off what would cover the header.
        frame.style.overflow = 'hidden'
        const slide = el.animate(from(plan.list), timing)
        // Lift the cut-off when this slide ends, unless a newer one has taken over.
        const lift = () => { if (gliding.includes(slide)) frame.style.overflow = '' }
        slide.finished.then(lift, () => {})
        gliding.push(slide)
      }
      // What is laid out under the list (the typing line, the typing box) moved by the whole change.
      if (frame?.hasAttribute('data-chat-list-frame')) {
        for (let below = frame.nextElementSibling; below; below = below.nextElementSibling) {
          if (!(below instanceof HTMLElement)) continue
          const position = getComputedStyle(below).position
          if (position === 'fixed' || position === 'absolute') continue
          gliding.push(below.animate(from(plan.below), timing))
        }
      }
    }
    const resized = new ResizeObserver(() => {
      const before = lastViewport.current
      lastViewport.current = el.clientHeight
      if (!before || before === el.clientHeight) return
      // Where the list was scrolled to before its height changed. Not what it
      // says now: a taller list may already have been pulled back to fit.
      const was = lastTop.current
      if (atBottom.current) pinBottom(el)
      // Not at the bottom: the last message that was in view stays in view.
      else { el.scrollTop = was + before - el.clientHeight; lastTop.current = el.scrollTop }
      glide(before - el.clientHeight, el.scrollTop - was)
    })
    resized.observe(el)
    return () => { grown.disconnect(); resized.disconnect(); stopGlide() }
  }, [conversationId, goToMarker, pinBottom])

  // The person's own scrolling (a finger, the wheel, the keys) lets go of the
  // "new messages" line. Scrolling done by this hook raises none of these.
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const letGo = () => { touched.current = true; onMarker.current = false }
    const down = () => { fingerDown.current = true }
    const up = () => { fingerDown.current = false }
    const opts = { passive: true } as const
    el.addEventListener('touchstart', down, opts)
    el.addEventListener('touchend', up, opts)
    el.addEventListener('touchcancel', up, opts)
    el.addEventListener('touchmove', letGo, opts)
    el.addEventListener('wheel', letGo, opts)
    el.addEventListener('keydown', letGo)
    return () => {
      fingerDown.current = false
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchend', up)
      el.removeEventListener('touchcancel', up)
      el.removeEventListener('touchmove', letGo)
      el.removeEventListener('wheel', letGo)
      el.removeEventListener('keydown', letGo)
    }
  }, [conversationId])

  // Reaching the top loads earlier messages.
  const reachTop = useRef(onReachTop)
  useEffect(() => { reachTop.current = onReachTop }, [onReachTop])
  useEffect(() => {
    const top = topRef.current, el = scrollerRef.current
    if (!top || !el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting) && prev.current.len > 0) reachTop.current()
    }, { root: el, rootMargin: '200px 0px 0px 0px' })
    io.observe(top)
    return () => io.disconnect()
  }, [conversationId, rows.length])

  const onScroll = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    // The list has just changed height and the resize handler has not run yet:
    // this is the browser fitting the scroll position to the new height, not
    // anyone scrolling. The handler needs the place as it was, so leave it.
    if (lastViewport.current && el.clientHeight !== lastViewport.current) return
    const top = el.scrollTop
    const movedUp = fingerDown.current || top < lastTop.current - 0.01
    lastTop.current = top
    const gap = el.scrollHeight - top - el.clientHeight
    if (gap < NEAR_BOTTOM) {
      atBottom.current = true
      onMarker.current = false
    } else if (atBottom.current && !movedUp && performance.now() > glideUntil.current) {
      // Still meant to be at the bottom, and the person did not scroll up: the
      // gap opened because something below grew (a picture finishing) between
      // the scroll and this event. Letting go here is what used to leave a
      // freshly opened chat stranded among older messages.
      pinBottom(el)
    } else if (performance.now() > glideUntil.current) {
      atBottom.current = false
    }
    if (atBottom.current) { setNewBelow(0); setShowJump(false) }
    else setShowJump(gap > 320)
  }, [pinBottom])

  return { scrollerRef, contentRef, topRef, onScroll, newBelow, showJump, toBottom }
}
