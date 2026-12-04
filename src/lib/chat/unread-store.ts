'use client'

import { useSyncExternalStore } from 'react'
import { capPlugin, isNative } from '@/lib/native'

/**
 * How much is waiting in chat, for the badges outside the chat page: the
 * Chat tab, the desktop rail and the app icon. The chat page and the
 * app-wide chat widget publish here from the list they already keep, so
 * nothing extra is fetched.
 */
export interface ChatUnread {
  /** Chats with something unread (muted ones only when they mention me). */
  chats: number
  /** Unread messages in those chats. */
  messages: number
  /** Unread messages that @mention me, muted chats included. */
  mentions: number
}

type Conv = { isMember: boolean; unread: number; mentionUnread?: number; notifyLevel: 'all' | 'mentions' | 'none' }

/** The badge counts, the way WhatsApp counts them: a muted chat stays quiet unless I am mentioned. */
export function countChatUnread(convs: Conv[]): ChatUnread {
  let chats = 0, messages = 0, mentions = 0
  for (const c of convs) {
    if (!c.isMember || c.unread <= 0) continue
    const m = Math.max(0, c.mentionUnread ?? 0)
    mentions += m
    if (c.notifyLevel === 'none' && m === 0) continue
    chats += 1
    messages += c.notifyLevel === 'none' ? m : c.unread
  }
  return { chats, messages, mentions }
}

/** Short badge text: 1–99, then 99+. */
export const badgeText = (n: number) => (n > 99 ? '99+' : String(n))

const EMPTY: ChatUnread = { chats: 0, messages: 0, mentions: 0 }
let current: ChatUnread = EMPTY
const listeners = new Set<() => void>()

export function publishChatUnread(convs: Conv[]) {
  const next = countChatUnread(convs)
  if (next.chats === current.chats && next.messages === current.messages && next.mentions === current.mentions) return
  current = next
  listeners.forEach(l => l())
  syncAppIconBadge(next.chats)
}

export function useChatUnread(): ChatUnread {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => current,
    () => EMPTY,
  )
}

let lastIcon = -1
/**
 * The number on the app icon: chats waiting. The phone apps use the Badge
 * plugin (in the next native build); an installed web app uses the Badging
 * API. Anywhere else this does nothing.
 */
function syncAppIconBadge(n: number) {
  if (n === lastIcon || typeof window === 'undefined') return
  lastIcon = n
  try {
    if (isNative()) {
      const Badge = capPlugin<{ set(o: { count: number }): Promise<void>; clear(): Promise<void> }>('Badge')
      void (n > 0 ? Badge?.set({ count: n }) : Badge?.clear())?.catch?.(() => {})
      return
    }
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
    void (n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.())?.catch(() => {})
  } catch { /* badges are a nicety */ }
}
