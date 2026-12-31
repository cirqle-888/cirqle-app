'use client'

import { useEffect, useRef } from 'react'
import { desktopPresence } from '@/lib/desktop'

/**
 * setInterval that only fires while the tab is actually visible, plus a single
 * catch-up run when the tab comes back into focus.
 *
 * EGRESS: the app's background polls (conversation lists, notifications) used
 * to run flat-out in every backgrounded tab, all day, whether or not anyone was
 * looking. With six users and a handful of pinned tabs that is a 24/7 floor of
 * Supabase traffic for data nobody is reading. Realtime subscriptions already
 * cover live updates; these polls are only a reconnect/missed-event safety net,
 * so pausing them while hidden costs nothing and saves the idle burn.
 *
 * The catch-up run has a minimum gap. Without one, every return to the tab
 * ran the work again — and alt-tabbing between two windows a few times is a
 * burst of server actions for data that was fetched seconds ago. A return
 * sooner than `minGapMs` after the last run is skipped; the regular interval
 * is untouched, so nothing waits longer than `ms` because of it.
 *
 * @param fn        work to run on each tick (also run once on mount)
 * @param ms        interval, only counted while visible
 * @param enabled   set false to disable entirely (e.g. no permission)
 * @param minGapMs  shortest time since the last run for a return to the tab to
 *                  run it again. Default: a third of `ms`, at most 60 s.
 */
export function useVisibleInterval(fn: () => void, ms: number, enabled = true, minGapMs?: number) {
  // Keep the latest callback without making it an effect dependency (so a new
  // inline closure each render doesn't tear down and rebuild the interval).
  // Written in an effect, not during render — react-hooks/refs.
  const saved = useRef(fn)
  useEffect(() => { saved.current = fn }, [fn])

  useEffect(() => {
    if (!enabled) return
    const visible = () =>
      typeof document === 'undefined' || document.visibilityState === 'visible'

    const gap = catchUpGapMs(ms, minGapMs)
    // When the work last ran, on this mount. null = not yet.
    let lastRun: number | null = null
    const run = () => { lastRun = Date.now(); saved.current() }

    const tick = () => {
      if (!visible()) return
      // The desktop app keeps its panes "visible" and its timers running while
      // it sits docked overnight, so on desktop also ask the OS whether anyone
      // is at the machine. A locked screen or a long idle skips the tick (each
      // one is a server run); the next tick after they are back runs as usual.
      const bridge = desktopPresence()
      if (!bridge) { run(); return }
      void bridge.query().then(
        a => { if (!desktopAsleep(a)) run() },
        () => run(),
      )
    }

    // Initial load on the next tick, matching the previous setTimeout(..., 0).
    const t0 = setTimeout(tick, 0)
    const id = setInterval(tick, ms)
    const onVisible = () => { if (visible() && shouldCatchUp(lastRun, Date.now(), gap)) run() }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearTimeout(t0)
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [ms, enabled, minGapMs])
}

/** The longest default gap: a slow poll must still catch up within a minute. */
const MAX_DEFAULT_GAP_MS = 60_000

/**
 * How long after a run a return to the tab is too soon to run again: the
 * caller's `minGapMs`, else a third of the interval, capped at 60 s.
 * Never negative, so a nonsense value cannot switch the catch-up off for good.
 */
export function catchUpGapMs(intervalMs: number, minGapMs?: number): number {
  const gap = minGapMs ?? Math.min(intervalMs / 3, MAX_DEFAULT_GAP_MS)
  return Number.isFinite(gap) && gap > 0 ? gap : 0
}

/**
 * Should a return to the tab run the work now? Yes if it has never run, or
 * last ran at least `gapMs` ago. A clock that went backwards (`now` before
 * `lastRunAt`) counts as "run it": better one extra fetch than a stale page.
 */
export function shouldCatchUp(lastRunAt: number | null, now: number, gapMs: number): boolean {
  if (lastRunAt === null) return true
  const since = now - lastRunAt
  return since < 0 || since >= gapMs
}

/** How long the desktop may sit untouched before background polls stop. */
export const DESKTOP_POLL_IDLE_MS = 15 * 60_000

/**
 * Is nobody at this desktop? Locked, or no input for DESKTOP_POLL_IDLE_MS.
 * A missing or nonsense answer counts as "someone is here": better one extra
 * fetch than a list that never refreshes.
 */
export function desktopAsleep(a: { idleSeconds?: unknown; locked?: unknown } | null | undefined): boolean {
  if (!a) return false
  if (a.locked === true) return true
  const idle = Number(a.idleSeconds)
  return Number.isFinite(idle) && idle * 1000 >= DESKTOP_POLL_IDLE_MS
}
