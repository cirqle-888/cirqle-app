'use client'

/**
 * A small choice the browser remembers (how a list is grouped, which view is
 * open), kept in localStorage.
 *
 * Built on useSyncExternalStore so the first render on the server and the
 * hydrating render agree on the fallback, and the stored value takes over in
 * the very next render: no hydration mismatch, no setState-in-effect, and a
 * change in one tab reaches the others through the storage event.
 */
import { useCallback, useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  window.addEventListener('storage', onChange)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onChange)
  }
}

export function useStoredChoice<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (next: T) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => {
      try {
        const raw = window.localStorage.getItem(key)
        return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
      } catch { return fallback }
    },
    () => fallback,
  )
  const set = useCallback((next: T) => {
    try { window.localStorage.setItem(key, next) } catch { /* private mode: the choice lasts this page only */ }
    listeners.forEach(l => l())
  }, [key])
  return [value, set]
}
