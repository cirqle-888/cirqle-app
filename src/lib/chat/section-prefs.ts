'use client'

import { useCallback, useSyncExternalStore } from 'react'

/**
 * Which chat-list sections are collapsed or hidden, remembered on this device.
 * Keys are the section keys: 'pinned', 'Clients', 'Direct messages', 'Team',
 * 'Internal groups', 'Departments', 'Work threads' (the phone's "By type"
 * grouping and the wide list share them), or a day / client key on the phone.
 * A hidden section's chats still turn up in search and under Unread.
 */
export interface SectionPrefs { collapsed: string[]; hidden: string[] }

const KEY = 'chat-section-prefs'
const EVENT = 'cirqle:chat-section-prefs'
export const EMPTY_PREFS: SectionPrefs = { collapsed: [], hidden: [] }

export function parseSectionPrefs(raw: string | null | undefined): SectionPrefs {
  try {
    const v = JSON.parse(raw || 'null') as Partial<SectionPrefs> | null
    const list = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length < 120))].slice(0, 100) : [])
    return { collapsed: list(v?.collapsed), hidden: list(v?.hidden) }
  } catch { return EMPTY_PREFS }
}

export function toggleIn(list: readonly string[], key: string, on?: boolean): string[] {
  const has = list.includes(key)
  const want = on ?? !has
  if (want === has) return [...list]
  return want ? [...list, key] : list.filter(k => k !== key)
}

const read = () => { try { return localStorage.getItem(KEY) ?? '' } catch { return '' } }
const subscribe = (cb: () => void) => {
  window.addEventListener('storage', cb)
  window.addEventListener(EVENT, cb)
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(EVENT, cb) }
}
function write(next: SectionPrefs) {
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* private window: not remembered */ }
  window.dispatchEvent(new Event(EVENT))
}

export function useSectionPrefs() {
  const raw = useSyncExternalStore(subscribe, read, () => '')
  const prefs = parseSectionPrefs(raw)
  const toggleCollapsed = useCallback((key: string) => {
    const cur = parseSectionPrefs(read())
    write({ ...cur, collapsed: toggleIn(cur.collapsed, key) })
  }, [])
  const setHidden = useCallback((key: string, hidden: boolean) => {
    const cur = parseSectionPrefs(read())
    write({ ...cur, hidden: toggleIn(cur.hidden, key, hidden) })
  }, [])
  /** Fold or unfold every one of these sections at once. */
  const setAllCollapsed = useCallback((keys: string[], collapsed: boolean) => {
    const cur = parseSectionPrefs(read())
    const rest = cur.collapsed.filter(k => !keys.includes(k))
    write({ ...cur, collapsed: collapsed ? [...rest, ...keys] : rest })
  }, [])
  const showAll = useCallback(() => {
    const cur = parseSectionPrefs(read())
    write({ ...cur, hidden: [] })
  }, [])
  return {
    isCollapsed: (key: string) => prefs.collapsed.includes(key),
    isHidden: (key: string) => prefs.hidden.includes(key),
    hidden: prefs.hidden,
    toggleCollapsed, setHidden, showAll, setAllCollapsed,
  }
}
