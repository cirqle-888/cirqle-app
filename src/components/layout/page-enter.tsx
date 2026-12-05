'use client'

import { useLayoutEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'

/** Same breakpoint as the chat's pane slide: one pane at a time, a phone. */
const PHONE = '(max-width: 47.99rem)'

/**
 * On a phone, a new page fades in instead of replacing the last one in a
 * single frame. Opacity only, on the page area: a slide would move the scroll
 * container, and with it everything fixed inside it. It starts on the page's
 * first frame, so nothing waits for it. Skipped on the first load, for
 * reduced motion, and on wide screens, where a page swap is expected to be
 * instant. Renders nothing.
 */
export function PageEnter() {
  const pathname = usePathname()
  const shown = useRef(pathname)
  useLayoutEffect(() => {
    if (shown.current === pathname) return
    shown.current = pathname
    const main = document.getElementById('main-content')
    if (!main || typeof main.animate !== 'function' || typeof window.matchMedia !== 'function') return
    if (!window.matchMedia(PHONE).matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const fade = main.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
    return () => fade.cancel()
  }, [pathname])
  return null
}
