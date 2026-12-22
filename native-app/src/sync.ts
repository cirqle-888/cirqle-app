import * as Crypto from 'expo-crypto'
import { api, Offline } from './api'
import * as db from './db'
import type { Conversation, Message } from './types'

/** Screens listen here; every change to the phone's database says which chat moved. */
type Listener = (conversationId: string | null) => void
const listeners = new Set<Listener>()
export const onChange = (fn: Listener) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const changed = (conversationId: string | null) => listeners.forEach(fn => fn(conversationId))

export let online = true
const onlineListeners = new Set<(v: boolean) => void>()
export const onOnline = (fn: (v: boolean) => void) => { onlineListeners.add(fn); return () => { onlineListeners.delete(fn) } }
export function setOnline(v: boolean) {
  if (v === online) return
  online = v
  onlineListeners.forEach(fn => fn(v))
  if (v) void flushOutbox()
}

async function quietly<T>(work: () => Promise<T>): Promise<T | null> {
  try { const out = await work(); setOnline(true); return out }
  catch (e) { if (e instanceof Offline) { setOnline(false); return null } throw e }
}

export async function refreshConversations(): Promise<string | null> {
  const res = await quietly(() => api.get<Conversation[]>('conversations'))
  if (!res) return null
  if (!res.ok) return res.error
  db.saveConversations(res.data)
  changed(null)
  return null
}

const syncKey = (id: string) => `sync:${id}`

/** Opening a chat: only what changed since last time, or its newest page the first time. */
export async function refreshMessages(conversationId: string, opening: boolean): Promise<string | null> {
  const since = db.kvGet(syncKey(conversationId))
  if (since) {
    const res = await quietly(() => api.get<{ messages: Message[]; syncAt: string; more: boolean }>(
      `messages?c=${conversationId}&since=${encodeURIComponent(since)}`))
    if (!res) return null
    // Not too far behind: take the changes. Otherwise fall through to the newest page.
    if (res.ok && !res.data.more) {
      db.saveMessages(res.data.messages)
      db.kvSet(syncKey(conversationId), res.data.syncAt)
      changed(conversationId)
      if (opening) void quietly(() => api.post('read', { conversationId }))
      return null
    }
  }
  const res = await quietly(() => api.get<{ messages: Message[]; nextCursor: string | null; syncAt?: string }>(
    `messages?c=${conversationId}${opening ? '&opening=1' : ''}`))
  if (!res) return null
  if (!res.ok) return res.error
  db.saveMessages(res.data.messages)
  if (res.data.syncAt) db.kvSet(syncKey(conversationId), res.data.syncAt)
  changed(conversationId)
  return null
}

/** Scrolling back past what the phone has. Returns false when there is nothing older. */
export async function loadOlder(conversationId: string): Promise<boolean> {
  const before = db.oldestKept(conversationId)
  if (!before) return false
  const res = await quietly(() => api.get<{ messages: Message[]; nextCursor: string | null }>(
    `messages?c=${conversationId}&before=${encodeURIComponent(before)}`))
  if (!res || !res.ok) return false
  db.saveMessages(res.data.messages)
  changed(conversationId)
  return res.data.messages.length > 0
}

/** Send: on the screen at once, kept in the outbox until the server has it. */
export function send(conversationId: string, body: string) {
  const text = body.trim()
  if (!text) return
  db.addToOutbox(Crypto.randomUUID(), conversationId, text)
  changed(conversationId)
  void flushOutbox()
}

export function retry(clientId: string, conversationId: string) {
  db.retryInOutbox(clientId)
  changed(conversationId)
  void flushOutbox()
}
export function discard(clientId: string, conversationId: string) {
  db.removeFromOutbox(clientId)
  changed(conversationId)
}

let flushing = false
export async function flushOutbox() {
  if (flushing) return
  flushing = true
  try {
    // In order, one at a time: messages must arrive in the order they were written.
    for (const item of db.readOutbox()) {
      if (item.failed) continue
      // The same clientId on a retry is stored once by the server.
      const res = await quietly(() => api.post<Message>('send', {
        conversationId: item.conversationId, body: item.body, clientId: item.clientId,
      }))
      if (!res) return // no connection: everything stays queued
      if (res.ok) { db.saveMessages([res.data]); db.removeFromOutbox(item.clientId) }
      else db.failInOutbox(item.clientId, res.error) // the server said no: do not retry by itself
      changed(item.conversationId)
    }
  } finally { flushing = false }
}
