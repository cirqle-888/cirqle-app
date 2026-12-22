import * as Crypto from 'expo-crypto'
import { api, Offline, SignedOut } from './api'
import * as db from './db'
import type { Conversation, Me, Message, Result } from './types'

/** Screens listen here; every change to the phone's database says which chat moved (null: the list). */
type Listener = (conversationId: string | null) => void
const listeners = new Set<Listener>()
export const onChange = (fn: Listener) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const changed = (conversationId: string | null) => listeners.forEach(fn => fn(conversationId))

let online = true
const onlineListeners = new Set<(v: boolean) => void>()
export const onOnline = (fn: (v: boolean) => void) => { onlineListeners.add(fn); return () => { onlineListeners.delete(fn) } }
/** What the last request, or the phone's own network state, says. */
export function setOnline(v: boolean) {
  if (v === online) return
  online = v
  onlineListeners.forEach(fn => fn(v))
}

const signedOutListeners = new Set<() => void>()
/** The server refused this sign-in. Nothing is removed here; the app decides. */
export const onSignedOut = (fn: () => void) => { signedOutListeners.add(fn); return () => { signedOutListeners.delete(fn) } }

let me: Me | null = null
let openChat: string | null = null
export const setMe = (who: Me | null) => { me = who }
/** The chat on screen: what arrives in it is read at once. */
export const setOpenChat = (id: string | null) => { openChat = id }

/** Whose answers count. Signing out moves it on, so a late answer for the last person is dropped. */
let turn = 0

/** The server's answer, or null when there was none to be had now (no connection, or signed out). */
async function ask<T>(work: () => Promise<Result<T>>): Promise<Result<T> | null> {
  const mine = turn
  try { const out = await work(); if (mine !== turn) return null; setOnline(true); return out }
  catch (e) {
    if (mine !== turn) return null
    if (e instanceof SignedOut) { signedOutListeners.forEach(fn => fn()); return null }
    if (e instanceof Offline) { setOnline(false); return null }
    throw e
  }
}

/**
 * One at a time: everything that reads chats from the server and writes them
 * here. Two answers that cross on the way could otherwise put an older copy of
 * a message over a newer one.
 */
let line: Promise<unknown> = Promise.resolve()
function inLine<T>(work: () => Promise<T>): Promise<T> {
  const mine = line.then(work, work)
  line = mine.catch(() => undefined)
  return mine
}

// ── The chat list ───────────────────────────────────────────────────────────

async function readList(): Promise<string | null> {
  const res = await ask(() => api.get<Conversation[]>('conversations'))
  if (!res) return null
  if (!res.ok) return res.error
  db.saveConversations(res.data)
  changed(null)
  return null
}
export const refreshConversations = () => inLine(readList)

/**
 * The whole list is the heaviest thing the app asks for. One change to it is
 * fetched at once; a run of changes is fetched together.
 */
export const LIST_GAP_MS = 10_000
let listReadAt = 0
let listTimer: ReturnType<typeof setTimeout> | null = null
function listMoved() {
  if (listTimer) return
  listTimer = setTimeout(() => {
    listTimer = null
    listReadAt = Date.now()
    void refreshConversations()
  }, Math.max(0, listReadAt + LIST_GAP_MS - Date.now()))
}

/** Says on the list's own row what just arrived, without asking for the list. False: the list must be read. */
function noteOnList(m: Message): boolean {
  if (m.kind === 'system') return true
  const c = db.readConversation(m.conversationId)
  if (!c) return false
  const last = c.lastMessage?.createdAt ?? ''
  if (m.createdAt < last) return true
  const isNew = m.createdAt > last
  if (!isNew && !m.deletedAt && !m.editedAt) return true
  const seen = m.senderId === me?.employeeId || m.conversationId === openChat
  db.putConversation({
    ...c,
    unread: isNew && !seen && !m.deletedAt ? c.unread + 1 : c.unread,
    lastMessage: {
      ...c.lastMessage, senderCqid: m.senderCqid, createdAt: m.createdAt,
      body: m.deletedAt ? 'Message deleted' : m.kind === 'text' ? m.body : `[${m.kind}]`,
    },
  })
  return true
}

// ── Catching up ─────────────────────────────────────────────────────────────

interface Feed {
  messages: Message[]; gone: string[]; resetChats: string[]; listChanged: boolean
  cursor: string; more: boolean; reset: boolean; waiting: boolean
}
const CURSOR = 'feed'
const NO_FEED = 'sync-unavailable'

/** One page of changes and the new position are kept together or not at all. */
function applyFeed(feed: Feed): { chats: Set<string>; readList: boolean; arrived: Set<string> } {
  const chats = new Set<string>()
  const arrived = new Set<string>()
  let list = feed.listChanged || feed.reset
  db.together(() => {
    // Away too long, or the first time: what is here may have gaps.
    if (feed.reset) db.distrustChats()
    for (const id of feed.resetChats) { db.dropChat(id); chats.add(id) }
    for (const id of feed.gone) {
      const m = db.readMessage(id)
      if (!m) continue
      db.removeMessage(id); chats.add(m.conversationId); list = true
    }
    for (const m of feed.messages) {
      const state = db.chatState(m.conversationId)
      const known = db.hasMessage(m.id)
      // Older than what this phone has whole: scrolling back brings it with everything around it.
      const keep = known || (!!state && (state.complete || m.createdAt >= state.floor))
      if (keep) db.putMessages([m])
      if (keep && !known && m.senderId !== me?.employeeId && !m.deletedAt) arrived.add(m.conversationId)
      if (!noteOnList(m)) list = true
      chats.add(m.conversationId)
    }
    db.kvSet(CURSOR, feed.cursor)
  })
  return { chats, readList: list, arrived }
}

let recheck: ReturnType<typeof setTimeout> | null = null
let recheckRound = 0
/** Look again in a moment (1 s, 2 s, 4 s … a minute at most), or not. */
function lookAgain(yes: boolean) {
  if (recheck) { clearTimeout(recheck); recheck = null }
  if (!yes) { recheckRound = 0; return }
  recheck = setTimeout(() => { recheck = null; void pull() }, Math.min(60_000, 1_000 * 2 ** Math.min(recheckRound++, 10)))
}

async function catchUp(): Promise<void> {
  const mine = turn
  let refused = false
  const off = onSignedOut(() => { refused = true })
  try {
    const waiting = await readChanges()
    if (mine === turn) lookAgain(waiting && !refused)
  } finally { off() }
}

/** True when there is more to come that no event will announce: no answer this time, or a change not readable yet. */
async function readChanges(): Promise<boolean> {
  for (;;) {
    const at = db.kvGet(CURSOR)
    const res = await ask(() => api.get<Feed>(`sync${at ? `?after=${encodeURIComponent(at)}` : ''}`))
    if (!res) return true
    if (!res.ok) {
      // A server without the list of changes: the open chat's newest page and the list, as before.
      if (res.error === NO_FEED) { if (openChat) await newestPage(openChat, false); await readList() }
      return false
    }
    const { chats, readList: list, arrived } = applyFeed(res.data)
    if (chats.size) changed(null)
    for (const id of chats) changed(id)
    // First time here, or a list with nothing on it: read it now, in line. Otherwise it may wait its turn.
    if (res.data.reset) await readList()
    else if (list) listMoved()
    // The chat on screen lost its copy (joined, cleared, away too long): read it again.
    if (openChat && !db.chatState(openChat)) await newestPage(openChat, true)
    else if (openChat && arrived.has(openChat)) void markRead(openChat)
    if (!res.data.more) return res.data.waiting
  }
}

let queued: Promise<void> | null = null
/** Brings every chat up to date. Asked for again while one waits its turn, that one covers both. */
export function pull(): Promise<void> {
  if (queued) return queued
  const mine: Promise<void> = inLine(() => { queued = null; return catchUp() })
  queued = mine
  return mine
}

// ── One chat ────────────────────────────────────────────────────────────────

interface Page { messages: Message[]; nextCursor: string | null }

/** The chat's newest page. Joined to what is kept if the two meet, otherwise it replaces it. */
async function newestPage(conversationId: string, opening: boolean): Promise<string | null> {
  const res = await ask(() => api.get<Page>(`messages?c=${conversationId}${opening ? '&opening=1' : ''}`))
  if (!res) return null
  if (!res.ok) return res.error
  const { messages, nextCursor } = res.data
  db.together(() => {
    const state = db.chatState(conversationId)
    const newest = db.newestKept(conversationId)
    const first = messages[0]?.createdAt ?? ''
    const meets = !!state && !!newest && newest >= first
    if (!meets) {
      db.dropChat(conversationId)
      db.setChatState(conversationId, { floor: first, complete: !nextCursor })
    }
    db.putMessages(messages)
  })
  if (opening) seen(conversationId)
  changed(conversationId)
  return null
}

function seen(conversationId: string) {
  const c = db.readConversation(conversationId)
  if (c?.unread) { db.putConversation({ ...c, unread: 0 }); changed(null) }
}
async function markRead(conversationId: string) {
  seen(conversationId)
  await ask(() => api.post('read', { conversationId }))
}

/** Opening a chat. What is kept shows already; a chat this phone has whole only needs the changes. */
export async function openChatNow(conversationId: string): Promise<string | null> {
  if (db.chatState(conversationId) && db.kvGet(CURSOR)) {
    void markRead(conversationId)
    await pull()
    return null
  }
  return inLine(() => newestPage(conversationId, true))
}

/** Scrolling back past what the phone has. `false`: there is nothing older. `null`: could not ask now. */
export function loadOlder(conversationId: string): Promise<boolean | null> {
  return inLine(async () => {
    const state = db.chatState(conversationId)
    if (!state) return null
    if (state.complete) return false
    const res = await ask(() => api.get<Page>(`messages?c=${conversationId}&before=${encodeURIComponent(state.floor)}`))
    if (!res || !res.ok) return null
    const { messages, nextCursor } = res.data
    db.together(() => {
      db.putMessages(messages)
      db.setChatState(conversationId, { floor: messages[0]?.createdAt ?? state.floor, complete: !nextCursor })
    })
    changed(conversationId)
    return messages.length > 0
  })
}

// ── Sending ─────────────────────────────────────────────────────────────────

/** Send: on the screen at once, kept in the outbox until the server has it. */
export function send(conversationId: string, body: string) {
  const text = body.trim()
  if (!text || !me) return
  db.addToOutbox(Crypto.randomUUID(), conversationId, text, me)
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

/** A message the server says no to is tried this often before it shows as not sent. */
export const MAX_ATTEMPTS = 3
/** 2 s, 4 s, 8 s … up to five minutes. */
export const backoff = (round: number) => Math.min(300_000, 2_000 * 2 ** Math.min(round, 10))

let flushing = false
let flushAgain = false
let noAnswer = 0
let flushTimer: ReturnType<typeof setTimeout> | null = null
function flushIn(ms: number) {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = setTimeout(() => { flushTimer = null; void flushOutbox() }, ms)
}

export async function flushOutbox(): Promise<void> {
  if (flushing) { flushAgain = true; return }
  flushing = true
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  try {
    do {
      flushAgain = false
      // Within a chat, messages arrive in the order they were written: one that waits holds back those after it.
      const held = new Set<string>()
      let soonest = Infinity
      for (const item of db.readOutbox()) {
        // Written by someone else who used this phone: never sent under another name.
        if (item.failed || !me || item.senderId !== me.employeeId || held.has(item.conversationId)) continue
        if (item.nextTryAt > Date.now()) { held.add(item.conversationId); soonest = Math.min(soonest, item.nextTryAt); continue }
        let signedOut = false
        const off = onSignedOut(() => { signedOut = true })
        // The same clientId on a retry is stored once by the server.
        const res = await ask(() => api.post<Message>('send', {
          conversationId: item.conversationId, body: item.body, clientId: item.clientId,
        })).finally(off)
        if (!res) {
          // Everything stays queued. Signed out, it waits for the person, not for a timer.
          if (!signedOut) flushIn(backoff(noAnswer++))
          return
        }
        noAnswer = 0
        if (res.ok) {
          db.together(() => { db.addMessage(res.data); db.removeFromOutbox(item.clientId); noteOnList(res.data) })
          changed(null)
        } else if (item.attempts + 1 >= MAX_ATTEMPTS) {
          db.failInOutbox(item.clientId, res.error)
        } else {
          const at = Date.now() + backoff(item.attempts)
          db.delayInOutbox(item.clientId, item.attempts + 1, at)
          held.add(item.conversationId); soonest = Math.min(soonest, at)
        }
        changed(item.conversationId)
      }
      if (soonest < Infinity) flushIn(Math.max(0, soonest - Date.now()))
    } while (flushAgain)
  } finally { flushing = false }
}

/** Signing out or in as someone else: nothing planned for the last person may still run. */
export function stop() {
  for (const t of [listTimer, recheck, flushTimer]) if (t) clearTimeout(t)
  listTimer = recheck = flushTimer = null
  recheckRound = noAnswer = listReadAt = 0
  me = null; openChat = null; turn++
}
