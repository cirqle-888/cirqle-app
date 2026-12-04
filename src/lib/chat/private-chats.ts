'use client'

import { useCallback, useSyncExternalStore } from 'react'

/**
 * Private chats: ones you mark to keep off screen while sharing it.
 *
 * Remembered on this device only (nothing is stored on the server, nobody else
 * sees which chats you marked). With "Hide private chats" on, they leave the
 * chat lists, search, the unread badges, and the toasts and banners this app
 * shows; they come back the moment it is turned off. Other tabs follow.
 */
export interface PrivateChats { ids: string[]; hiding: boolean }

const KEY = 'chat-private'
const EVENT = 'cirqle:chat-private'
export const NO_PRIVATE: PrivateChats = { ids: [], hiding: false }

export function parsePrivateChats(raw: string | null | undefined): PrivateChats {
  try {
    const v = JSON.parse(raw || 'null') as Partial<PrivateChats> | null
    const ids = Array.isArray(v?.ids)
      ? [...new Set(v.ids.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length < 80))].slice(0, 500)
      : []
    return { ids, hiding: v?.hiding === true }
  } catch { return NO_PRIVATE }
}

/** The list without the chats hidden right now (the same list when none are). */
export function withoutHidden<T extends { id: string }>(list: T[], p: PrivateChats): T[] {
  if (!p.hiding || p.ids.length === 0) return list
  const hide = new Set(p.ids)
  return list.filter(c => !hide.has(c.id))
}

const read = () => { try { return localStorage.getItem(KEY) ?? '' } catch { return '' } }
const subscribe = (cb: () => void) => {
  window.addEventListener('storage', cb)
  window.addEventListener(EVENT, cb)
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(EVENT, cb) }
}
function write(next: PrivateChats) {
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* private window: not remembered */ }
  window.dispatchEvent(new Event(EVENT))
}

/** For realtime handlers outside React: is this chat out of sight right now? */
export function isChatHiddenNow(conversationId: string): boolean {
  if (typeof window === 'undefined') return false
  const p = parsePrivateChats(read())
  return p.hiding && p.ids.includes(conversationId)
}

export function usePrivateChats() {
  const raw = useSyncExternalStore(subscribe, read, () => '')
  const state = parsePrivateChats(raw)
  const setPrivate = useCallback((id: string, on: boolean) => {
    const cur = parsePrivateChats(read())
    const ids = on ? [...new Set([...cur.ids, id])] : cur.ids.filter(x => x !== id)
    write({ ...cur, ids })
  }, [])
  const setHiding = useCallback((hiding: boolean) => {
    write({ ...parsePrivateChats(read()), hiding })
  }, [])
  return {
    ...state,
    isPrivate: (id: string) => state.ids.includes(id),
    isHidden: (id: string) => state.hiding && state.ids.includes(id),
    setPrivate, setHiding,
  }
}
