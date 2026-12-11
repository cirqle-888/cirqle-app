'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { usePermissions } from '@/contexts/permission-context'
import { safeNextPath } from '@/lib/safe-next-path'

const KEY = 'cirqle-last-page'

/**
 * The app always opens on Chat (the manifest launches at
 * `/dashboard/chat?source=pwa`, and the web root and sign-in go there too).
 * This drops the launch marker from the address, and keeps remembering the
 * last page per person so it can be offered again if that is ever wanted
 * (on a shared device someone else's page is never used). Renders nothing.
 */
export function LastPageRestorer() {
  const pathname = usePathname()
  const { user } = usePermissions()
  const who = user.authId
  // An admin previewing someone must not overwrite, or follow, their own page.
  const active = !!who && !user.isViewAs

  // Restore — declared before the save effect so it reads the saved page
  // before anything can replace it.
  useEffect(() => {
    if (!active) return
    if (window.location.pathname !== '/dashboard/chat') return
    if (new URLSearchParams(window.location.search).get('source') !== 'pwa') return
    // Only the address changes. router.replace here asked the server for the
    // chat page a second time on every launch from the home screen.
    window.history.replaceState(window.history.state, '', '/dashboard/chat')
  }, [active, who])

  // Save, whenever the page changes and whenever the app is hidden — the
  // moment before the OS may discard it.
  useEffect(() => {
    if (!active) return
    const save = () => {
      const { pathname: p, search } = window.location
      if (search.includes('source=pwa') || search.includes('denied=')) return
      const path = safeNextPath(p + search)
      if (!path) return
      try { window.localStorage.setItem(KEY, JSON.stringify({ who, path })) } catch {}
    }
    save()
    const onHide = () => { if (document.visibilityState === 'hidden') save() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', save)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', save)
    }
  }, [active, who, pathname])

  return null
}
