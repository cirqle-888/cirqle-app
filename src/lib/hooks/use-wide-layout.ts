'use client'

import { useCallback, useSyncExternalStore } from 'react'

/**
 * Is the window at least `minWidth` pixels wide (Tailwind's `lg` by default)?
 *
 * `null` on the server and for the first paint in the browser, then the real
 * answer, kept current as the window is resized or a tablet is turned.
 *
 * For a page that holds the same list in two layouts — cards for a phone, a
 * table for a desk — and hides one with CSS. A hidden layout is still built:
 * every row twice. With this the page builds both only for the first paint
 * (so the server's HTML and the browser's agree) and afterwards only the one
 * that can be seen:
 *
 *   const wide = useWideLayout()
 *   {wide !== true  && <div className="lg:hidden">…cards…</div>}
 *   {wide !== false && <div className="hidden lg:block">…table…</div>}
 */
export function useWideLayout(minWidth = 1024): boolean | null {
  const query = `(min-width: ${minWidth}px)`
  const subscribe = useCallback((onChange: () => void) => {
    const mq = window.matchMedia(query)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => window.matchMedia(query).matches,
    () => null,
  )
}
