'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

/** Who is typing (or recording a voice note) where: conversation → person → when they last said so. */
export type TypingMap = Record<string, Record<string, { cqid: string; at: number; recording?: boolean }>>

/** A typist disappears this long after their last keystroke signal. */
export const TYPING_TTL_MS = 4500
/** Keystrokes send at most one signal this often. */
const SEND_EVERY_MS = 2000
/** Listen in at most this many chats (the most recent ones). */
export const MAX_TYPING_ROOMS = 60

export const typingTopic = (conversationId: string) => `chat-typing:${conversationId}`

/** Drop typists who have gone quiet; the same object when nothing changed. */
export function pruneTyping(map: TypingMap, now: number): TypingMap {
  let changed = false
  const next: TypingMap = {}
  for (const [conv, people] of Object.entries(map)) {
    const kept = Object.fromEntries(Object.entries(people).filter(([, v]) => now - v.at < TYPING_TTL_MS))
    if (Object.keys(kept).length !== Object.keys(people).length) changed = true
    if (Object.keys(kept).length) next[conv] = kept
  }
  return changed ? next : map
}

/** `recording`: a voice note is being recorded, not words typed. An app that does not know it shows "typing". */
type Payload = { employeeId?: string; cqid?: string; stop?: boolean; recording?: boolean }
type Channel = ReturnType<ReturnType<typeof createClient>['channel']>

// The topics live here, outside React, so a chat page that remounts (Strict
// Mode, or leaving and coming back) reuses the joined topic instead of asking
// for one that is still being left — the realtime client would hand back the
// leaving channel, and adding a listener to it throws. A topic is left a
// moment after nobody wants it.
let client: ReturnType<typeof createClient> | null = null
const rooms = new Map<string, { ch: Channel; leave?: ReturnType<typeof setTimeout> }>()
const sinks = new Set<(conversationId: string, p: Payload) => void>()
/** "Read this message again": sent by whoever reacted to it (reactions are not sent live by the database). */
type Changed = { messageId?: string }
const changeSinks = new Set<(conversationId: string, messageId: string) => void>()

function join(id: string) {
  const room = rooms.get(id)
  if (room) { clearTimeout(room.leave); room.leave = undefined; return }
  client ??= createClient()
  const ch = client.channel(typingTopic(id), { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'typing' }, ({ payload }) => { for (const sink of sinks) sink(id, payload as Payload) })
    .on('broadcast', { event: 'changed' }, ({ payload }) => {
      const messageId = (payload as Changed).messageId
      if (typeof messageId === 'string' && messageId) for (const sink of changeSinks) sink(id, messageId)
    })
    .subscribe()
  rooms.set(id, { ch })
}
function leaveSoon(id: string) {
  const room = rooms.get(id)
  if (!room || room.leave) return
  room.leave = setTimeout(() => {
    rooms.delete(id)
    void client?.removeChannel(room.ch)
  }, 1500)
}
function send(id: string, payload: Payload) {
  void rooms.get(id)?.ch.send({ type: 'broadcast', event: 'typing', payload })
}

/**
 * Tell everyone who has this chat in their list that one message changed in a
 * way the database does not announce (a reaction). It carries only the
 * message's id: each listener reads the message again under its own access.
 */
export function announceMessageChanged(conversationId: string, messageId: string): void {
  void rooms.get(conversationId)?.ch.send({ type: 'broadcast', event: 'changed', payload: { messageId } satisfies Changed })
}
/** Hear announceMessageChanged from others. Returns the way to stop listening. */
export function onMessageChanged(listener: (conversationId: string, messageId: string) => void): () => void {
  changeSinks.add(listener)
  return () => { changeSinks.delete(listener) }
}

/**
 * "… is typing" for every chat in the list, not only the open one.
 *
 * Each chat has its own broadcast topic, named after its id: only people who
 * have the chat in their list know it, and nothing is stored. The signal
 * carries the typist's CQID only; the viewer's name rules turn it into a name.
 * (It used to go out on a topic unique to the sender's own tab, so nobody
 * ever received it.)
 */
export function useChatTyping(conversationIds: string[], me: { employeeId: string; cqid: string }) {
  const [typing, setTyping] = useState<TypingMap>({})
  const lastSent = useRef<{ conv: string; at: number; recording: boolean }>({ conv: '', at: 0, recording: false })

  useEffect(() => {
    const sink = (id: string, p: Payload) => {
      if (!p.employeeId || p.employeeId === me.employeeId) return
      setTyping(prev => {
        const people = { ...(prev[id] ?? {}) }
        if (p.stop) delete people[p.employeeId!]
        else people[p.employeeId!] = { cqid: p.cqid ?? '', at: Date.now(), ...(p.recording ? { recording: true } : {}) }
        const next = { ...prev }
        if (Object.keys(people).length) next[id] = people
        else delete next[id]
        return next
      })
    }
    sinks.add(sink)
    return () => { sinks.delete(sink) }
  }, [me.employeeId])

  // One topic per chat, kept in step with the list.
  const key = conversationIds.slice(0, MAX_TYPING_ROOMS).join(',')
  useEffect(() => {
    const ids = key ? key.split(',') : []
    ids.forEach(join)
    return () => ids.forEach(leaveSoon)
  }, [key])

  // Quiet typists fade out.
  useEffect(() => {
    const t = setInterval(() => setTyping(prev => pruneTyping(prev, Date.now())), 1500)
    return () => clearInterval(t)
  }, [])

  /**
   * Call on each keystroke in a chat's composer, or again and again while a
   * voice note is being recorded (`recording`); throttled.
   */
  const sendTyping = useCallback((conversationId: string | null, recording = false) => {
    if (!conversationId) return
    const now = Date.now()
    const last = lastSent.current
    if (last.conv === conversationId && last.recording === recording && now - last.at < SEND_EVERY_MS) return
    lastSent.current = { conv: conversationId, at: now, recording }
    send(conversationId, { employeeId: me.employeeId, cqid: me.cqid, ...(recording ? { recording: true } : {}) })
  }, [me.employeeId, me.cqid])

  /** The message went out: stop showing me as typing there at once. */
  const stopTyping = useCallback((conversationId: string | null) => {
    if (!conversationId) return
    lastSent.current = { conv: '', at: 0, recording: false }
    send(conversationId, { employeeId: me.employeeId, cqid: me.cqid, stop: true })
  }, [me.employeeId, me.cqid])

  /** Their message arrived: they are no longer typing it. */
  const clearTypist = useCallback((conversationId: string, employeeId: string) => {
    setTyping(prev => {
      if (!prev[conversationId]?.[employeeId]) return prev
      const people = { ...prev[conversationId] }
      delete people[employeeId]
      const next = { ...prev }
      if (Object.keys(people).length) next[conversationId] = people
      else delete next[conversationId]
      return next
    })
  }, [])

  return { typing, sendTyping, stopTyping, clearTypist }
}

/** Who is typing in each chat, for the list rows (one value, no prop threading). */
export const TypingContext = createContext<TypingMap>({})

/** The CQIDs of whoever is typing in this chat right now. */
export function useTypistsIn(conversationId: string): string[] {
  const people = useContext(TypingContext)[conversationId]
  return people ? Object.values(people).map(p => p.cqid) : []
}

/** Is anyone in this chat recording a voice note right now? */
export function useRecordingIn(conversationId: string): boolean {
  const people = useContext(TypingContext)[conversationId]
  return people ? Object.values(people).some(p => p.recording) : false
}

/** `recording`: say "recording audio" instead, when that is what they are all doing. */
export function typingLabel(names: string[], recording = false): string {
  const doing = recording ? 'recording audio…' : 'typing…'
  if (names.length === 0) return ''
  if (names.length === 1) return `${names[0]} is ${doing}`
  if (names.length === 2) return `${names[0]} and ${names[1]} are ${doing}`
  return `${names[0]} and ${names.length - 1} others are ${doing}`
}

/** The line for one chat: who is typing, or recording when every one of them is. */
export function activityLabel(people: { cqid: string; recording?: boolean }[], nameOf: (cqid: string) => string, direct: boolean): string {
  if (people.length === 0) return ''
  const recording = people.every(p => p.recording)
  if (direct) return recording ? 'recording audio…' : 'typing…'
  return typingLabel(people.map(p => nameOf(p.cqid)), recording)
}
