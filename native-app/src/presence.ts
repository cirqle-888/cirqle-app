import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'
import type { Me } from './types'

/**
 * "typing…" and "recording audio…" in the open chat, and a word from whoever
 * reacted to a message (the database does not announce reactions).
 *
 * The same topic and the same words the website uses (src/lib/chat/use-typing
 * in the web project), so phone and web see each other. Nothing is stored.
 * Only the chat on screen is listened to: one topic, not one per chat.
 */
export interface Activity { cqid: string; recording: boolean }
type Payload = { employeeId?: string; cqid?: string; stop?: boolean; recording?: boolean }
interface Watcher { activity: (who: Activity[]) => void; changed: (messageId: string) => void }

/** Someone disappears this long after their last signal. */
const TTL_MS = 4500
/** Typing or recording sends at most one signal this often. */
const SEND_EVERY_MS = 2000

interface Room {
  id: string; channel: RealtimeChannel; watcher: Watcher | null
  people: Map<string, { cqid: string; recording: boolean; at: number }>
  fade: ReturnType<typeof setInterval>; leave?: ReturnType<typeof setTimeout>
}
// Kept outside the screens: a chat reopened at once reuses its topic instead of joining one still being left.
const rooms = new Map<string, Room>()
let lastSent = { id: '', at: 0, recording: false }

function tell(room: Room) {
  room.watcher?.activity([...room.people.values()].map(p => ({ cqid: p.cqid, recording: p.recording })))
}

/** Listen in the chat on screen. Returns the way to stop. */
export function join(conversationId: string, me: Me, watcher: Watcher): () => void {
  let room = rooms.get(conversationId)
  if (room) {
    if (room.leave) { clearTimeout(room.leave); room.leave = undefined }
    room.watcher = watcher
  } else {
    const people: Room['people'] = new Map()
    const channel = supabase.channel(`chat-typing:${conversationId}`, { config: { broadcast: { self: false } } })
    const made: Room = {
      id: conversationId, channel, watcher, people,
      fade: setInterval(() => {
        const now = Date.now()
        let gone = false
        for (const [id, p] of people) if (now - p.at >= TTL_MS) { people.delete(id); gone = true }
        if (gone) tell(made)
      }, 1500),
    }
    channel
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        const p = payload as Payload
        if (!p.employeeId || p.employeeId === me.employeeId) return
        if (p.stop) people.delete(p.employeeId)
        else people.set(p.employeeId, { cqid: p.cqid ?? '', recording: !!p.recording, at: Date.now() })
        tell(made)
      })
      .on('broadcast', { event: 'changed' }, ({ payload }) => {
        const id = (payload as { messageId?: unknown }).messageId
        if (typeof id === 'string' && id) made.watcher?.changed(id)
      })
      .subscribe()
    rooms.set(conversationId, made)
    room = made
  }
  const mine = room
  return () => {
    mine.watcher = null
    mine.leave ??= setTimeout(() => {
      clearInterval(mine.fade)
      rooms.delete(mine.id)
      void supabase.removeChannel(mine.channel)
    }, 1500)
  }
}

function say(conversationId: string, payload: Payload) {
  void rooms.get(conversationId)?.channel.send({ type: 'broadcast', event: 'typing', payload })
}

/** Call on every keystroke, or again and again while a voice note records: sent at most every two seconds. */
export function active(conversationId: string, me: Me, recording = false) {
  const now = Date.now()
  if (lastSent.id === conversationId && lastSent.recording === recording && now - lastSent.at < SEND_EVERY_MS) return
  lastSent = { id: conversationId, at: now, recording }
  say(conversationId, { employeeId: me.employeeId, cqid: me.cqid, ...(recording ? { recording: true } : {}) })
}

/** Sent, or given up: stop showing me as typing or recording at once. */
export function quiet(conversationId: string, me: Me) {
  if (lastSent.id !== conversationId) return
  lastSent = { id: '', at: 0, recording: false }
  say(conversationId, { employeeId: me.employeeId, cqid: me.cqid, stop: true })
}

/** I reacted to this message: everyone with the chat open reads it again. */
export function announceChanged(conversationId: string, messageId: string) {
  void rooms.get(conversationId)?.channel.send({ type: 'broadcast', event: 'changed', payload: { messageId } })
}

/** "CQID07 is typing…", "recording audio…" in a chat of two. */
export function activityLabel(who: Activity[], direct: boolean): string {
  if (who.length === 0) return ''
  const doing = who.every(p => p.recording) ? 'recording audio…' : 'typing…'
  if (direct) return doing
  if (who.length === 1) return `${who[0].cqid} is ${doing}`
  if (who.length === 2) return `${who[0].cqid} and ${who[1].cqid} are ${doing}`
  return `${who[0].cqid} and ${who.length - 1} others are ${doing}`
}
