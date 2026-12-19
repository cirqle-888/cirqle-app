'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { usePermissions } from '@/contexts/permission-context'
import { keepOfflineShell } from '@/lib/offline/shell'
import { capPlugin, isNative } from '@/lib/native'
import { addPushNotificationHandlers } from '@/lib/native-push'
import { syncChatOfPush, syncChatsInShade } from '@/lib/chat/push-sync'
import { takeInbox } from '@/lib/chat/push-inbox'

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

  // Fetch on push (lib/chat/push-sync): in the phone apps, each chat a push
  // names is brought up to date on the device, so Chat opens on it at once,
  // even with no connection by then. Never while viewing as someone else.
  const owner = keep ? user.employeeId : ''
  useEffect(() => {
    if (!owner || !isNative()) return
    // First what the app fetched while it was closed (works with no
    // connection), then the chats whose alerts are still in the shade.
    const catchUp = () => { void takeInbox(owner).finally(() => { void syncChatsInShade(owner) }) }
    catchUp()
    const stopPush = addPushNotificationHandlers({ onReceived: n => { void syncChatOfPush(owner, n) } })
    type Handle = { remove: () => Promise<void> }
    const App = capPlugin<{ addListener?: (e: 'appStateChange', fn: (s: { isActive: boolean }) => void) => Promise<Handle> | Handle }>('App')
    let handle: Handle | null = null
    let stopped = false
    Promise.resolve(App?.addListener?.('appStateChange', ({ isActive }) => { if (isActive) catchUp() }))
      .then(h => { if (!h) return; if (stopped) void h.remove().catch(() => {}); else handle = h })
      .catch(() => {})
    return () => { stopped = true; stopPush(); if (handle) void handle.remove().catch(() => {}) }
  }, [owner])

  return null
}
