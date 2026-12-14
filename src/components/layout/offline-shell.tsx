'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { usePermissions } from '@/contexts/permission-context'
import { keepOfflineShell } from '@/lib/offline/shell'

/** After the page has settled, so its late files are on the list too. */
const SETTLE_MS = 4000

/**
 * Keeps what the app needs to open with no connection (see
 * src/lib/offline/shell.ts). Runs again on each page, because each page
 * brings files of its own. Renders nothing.
 */
export function OfflineShell() {
  const pathname = usePathname()
  const { user } = usePermissions()
  const keep = !!user.authId && !user.isViewAs

  useEffect(() => {
    if (!user.authId) return
    // An admin viewing as someone: forget at once, do not wait.
    const t = setTimeout(() => { void keepOfflineShell({ keep }) }, keep ? SETTLE_MS : 0)
    return () => clearTimeout(t)
  }, [pathname, keep, user.authId])

  return null
}
