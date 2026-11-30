'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Draw a long list a part at a time.
 *
 * A page that draws a thousand rows at once makes the browser build tens of
 * thousands of elements before anything can be scrolled or typed into — the
 * Cash Book was drawing about 45,000. Nobody reads row 900 on arrival, so the
 * first rows are drawn now and the rest as the reader gets near the end.
 *
 * Nothing about the DATA changes: totals, filters, search and exports work on
 * the whole list as before. Only how much of it is on screen does.
 *
 *   const { shown, hasMore, sentinelRef, showAll } = useProgressiveList(rows.length, { resetKey })
 *   rows.slice(0, shown).map(…)
 *   {hasMore && <div key={shown} ref={sentinelRef} />}
 *
 * The marker must be keyed by `shown`: a fresh element is observed afresh, so
 * a marker that is still in view after more rows were drawn asks again.
 */
export function useProgressiveList(
  total: number,
  opts?: {
    /** Rows drawn at first. */
    initial?: number
    /** Rows added each time the marker comes into view. */
    step?: number
    /** When this changes (a filter, a sort), start again from `initial`. */
    resetKey?: unknown
    /** Always draw at least this many — for a row that must be on screen (a deep link). */
    ensure?: number
    /** Remember how far the list was drawn, for this browser tab, so coming
     *  back to it (and the scroll position kept for it) finds the rows there. */
    storageKey?: string
  },
) {
  const initial = opts?.initial ?? 60
  const step = opts?.step ?? 120
  const [count, setCount] = useState(initial)

  // Start over when the list itself changes. Adjusting state during render is
  // React's documented way to reset on a changed input, and avoids drawing one
  // frame of the old length first.
  const [seenKey, setSeenKey] = useState(opts?.resetKey)
  if (seenKey !== opts?.resetKey) {
    setSeenKey(opts?.resetKey)
    setCount(initial)
  }

  // Coming back to the list: draw as far as it was drawn when it was left.
  // Read after mount, never during render, so the first paint matches the
  // server's. The saved figure belongs to one filter state and is dropped
  // with it.
  const store = opts?.storageKey ? `progressive-list:${opts.storageKey}` : null
  const keyText = typeof opts?.resetKey === 'string' ? opts.resetKey : ''
  useEffect(() => {
    if (!store) return
    let restore = 0
    try {
      const saved = JSON.parse(sessionStorage.getItem(store) ?? 'null') as { key?: string; count?: number } | null
      if (saved && saved.key === keyText && typeof saved.count === 'number' && saved.count > initial) restore = saved.count
    } catch { /* storage unavailable: the list simply starts short */ }
    if (!restore) return
    // Deferred a tick, like the app's other on-arrival restores: no state is
    // set in the effect's own body.
    const t = setTimeout(() => setCount(c => Math.max(c, restore)), 0)
    return () => clearTimeout(t)
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store])
  // The saved figure is only cleared once this visit has drawn further itself:
  // on arrival the list is short for a moment, and clearing then would throw
  // away the very figure that is about to be restored.
  const grew = useRef(false)
  useEffect(() => {
    if (!store) return
    try {
      if (count > initial) {
        grew.current = true
        sessionStorage.setItem(store, JSON.stringify({ key: keyText, count: Math.min(count, 100_000) }))
      } else if (grew.current) {
        sessionStorage.removeItem(store)
      }
    } catch { /* ignore */ }
  }, [store, keyText, count, initial])

  const shown = Math.min(total, Math.max(count, opts?.ensure ?? 0))

  // One observer per marker: a page may hold the list in two layouts (cards
  // on a phone, a table on a desk), each with its own marker, and only the one
  // that is actually on screen ever comes into view. The cleanup is returned
  // to React, which runs it when that marker leaves the page.
  const sentinelRef = useCallback((el: Element | null) => {
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setCount(c => c + step)
    })
    io.observe(el)
    return () => io.disconnect()
  }, [step])

  const showAll = useCallback(() => setCount(Number.MAX_SAFE_INTEGER), [])

  return { shown, hasMore: shown < total, sentinelRef, showAll }
}

/**
 * The first `limit` rows of a grouped list. A group is never cut in half — its
 * heading states how many rows it has — except a single group holding
 * everything, which is simply the ungrouped list.
 */
export function takeGroupedRows<G extends { rows: readonly unknown[] }>(groups: readonly G[], limit: number): G[] {
  if (groups.length === 1) {
    const only = groups[0]
    return only.rows.length <= limit ? [only] : [{ ...only, rows: only.rows.slice(0, limit) }]
  }
  const out: G[] = []
  let left = limit
  for (const g of groups) {
    if (left <= 0) break
    out.push(g)
    left -= g.rows.length
  }
  return out
}
