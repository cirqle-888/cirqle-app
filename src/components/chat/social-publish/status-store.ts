'use client'

/**
 * The social status of approved bubbles on screen, fetched in one batch per
 * render burst, plus the "open the Schedule sheet for this message" signal.
 * Module-level so a bubble needs no props from the chat page.
 */

import { useSyncExternalStore } from 'react'
import { publishStatusForMessages } from '@/app/(dashboard)/dashboard/chat/social-publish-actions'
import type { BubbleStatus } from '@/lib/social-publish/service'

interface State {
  statuses: Record<string, BubbleStatus | null>
  perms: { prepare: boolean; approve: boolean; view: boolean } | null
  open: { messageId: string; returnFocus: HTMLElement | null } | null
}

let state: State = { statuses: {}, perms: null, open: null }
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; emit() }

let pending = new Set<string>()
let timer: ReturnType<typeof setTimeout> | null = null
const requested = new Set<string>()

function flush() {
  timer = null
  const ids = [...pending]
  pending = new Set()
  if (!ids.length) return
  void publishStatusForMessages(ids).then(res => {
    if (!res.ok) return
    const statuses = { ...state.statuses }
    for (const id of ids) statuses[id] = res.data.statuses[id] ?? null
    set({ statuses, perms: res.data.perms })
  }).catch(() => { for (const id of ids) requested.delete(id) })
}

/** Ask for a message's status (batched). Safe to call on every render. */
export function want(messageId: string, force = false) {
  if (!force && requested.has(messageId)) return
  requested.add(messageId)
  pending.add(messageId)
  if (!timer) timer = setTimeout(flush, 60)
}

export function setStatus(messageId: string, status: BubbleStatus | null) {
  set({ statuses: { ...state.statuses, [messageId]: status } })
}

export function openSheetFor(messageId: string, returnFocus: HTMLElement | null) {
  set({ open: { messageId, returnFocus } })
}

export function closeSheet() {
  const f = state.open?.returnFocus
  set({ open: null })
  // Back to where the person was: the button they pressed.
  if (f && document.contains(f)) setTimeout(() => f.focus(), 0)
}

function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } }

export function usePublishState(): State {
  return useSyncExternalStore(subscribe, () => state, () => state)
}
