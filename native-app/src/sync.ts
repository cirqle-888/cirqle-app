import * as Crypto from 'expo-crypto'
import { api, Offline, SignedOut } from './api'
import * as db from './db'
import * as files from './files'
import type { Conversation, Me, Message, OutboxExtra, ReplySnapshot, Result } from './types'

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

const isPicture = (mimeType: string | null | undefined) => (mimeType ?? '').startsWith('image/')
/** One line that stands for a message: on the chat list, and in a reply to it. */
export function preview(m: Message): string {
  if (m.kind === 'voice') return '🎤 Voice message'
  const file = m.attachments[0]
  if (file) return m.body || (isPicture(file.mimeType) ? '📷 Photo' : `📎 ${file.fileName}`)
  return m.body || `[${m.kind}]`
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
      body: m.deletedAt ? 'Message deleted' : preview(m),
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
    // "It reached this phone": the sender's second tick. The open chat is read, which says the same and more.
    for (const id of arrived) if (id !== openChat) void ask(() => api.post('delivered', { conversationId: id }))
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

/** What a reply keeps of the message it answers, so it shows at once and with no connection. */
export function replySnapshot(m: Message): ReplySnapshot {
  return {
    messageId: m.id, senderId: m.senderId, senderCqid: m.senderCqid ?? '', kind: m.kind,
    preview: preview(m).slice(0, 140), ...(m.kind === 'voice' && m.metadata?.durationMs ? { durationMs: m.metadata.durationMs } : {}),
  }
}

/** Send: on the screen at once, kept in the outbox until the server has it. */
export function send(conversationId: string, body: string, replyTo?: Message | null) {
  const text = body.trim()
  if (!text || !me) return
  db.addToOutbox(Crypto.randomUUID(), conversationId, text, me, 'text', replyTo ? { replyTo: replySnapshot(replyTo) } : {})
  changed(conversationId)
  void flushOutbox()
}

export interface Recording { uri: string; durationMs: number; peaks: number[]; mimeType: string }
/** A voice note: its bubble is in the chat the moment the finger lifts, and it plays from the phone's own file. */
export function sendVoice(conversationId: string, rec: Recording, replyTo?: Message | null) {
  if (!me) return
  db.addToOutbox(Crypto.randomUUID(), conversationId, '', me, 'voice', {
    uri: rec.uri, fileName: 'voice-note.m4a', mimeType: rec.mimeType, sizeBytes: files.sizeOf(rec.uri),
    durationMs: Math.round(rec.durationMs), peaks: rec.peaks, ...(replyTo ? { replyTo: replySnapshot(replyTo) } : {}),
  })
  changed(conversationId)
  void flushOutbox()
}

export interface PickedFile { uri: string; fileName: string; mimeType: string; sizeBytes?: number; width?: number; height?: number }
/** Pictures and files, each its own message. The words go with the first one. */
export function sendFiles(conversationId: string, picked: PickedFile[], caption = '') {
  if (!me) return
  picked.forEach((f, i) => {
    db.addToOutbox(Crypto.randomUUID(), conversationId, i === 0 ? caption.trim() : '', me!, 'file', {
      uri: f.uri, fileName: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes || files.sizeOf(f.uri),
      ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
    })
  })
  changed(conversationId)
  void flushOutbox()
}

// How far a file being sent has got, for its bubble. Not kept: after a restart it starts again.
const progress = new Map<string, number>()
const progressListeners = new Set<(clientId: string) => void>()
export const uploadProgress = (clientId: string) => progress.get(clientId) ?? 0
export const onUploadProgress = (fn: (clientId: string) => void) => { progressListeners.add(fn); return () => { progressListeners.delete(fn) } }
function setProgress(clientId: string, fraction: number | null) {
  if (fraction === null) progress.delete(clientId)
  else progress.set(clientId, fraction)
  progressListeners.forEach(fn => fn(clientId))
}

/**
 * One waiting message to the server. A file goes to the store first; where it
 * went is written down, so a second try sends only the message.
 * `null`: no answer could be had now.
 */
async function deliver(item: db.OutboxItem): Promise<Result<Message> | null> {
  const { clientId, conversationId, extra } = item
  const replyToId = extra.replyTo?.messageId
  if (item.kind === 'text') {
    return ask(() => api.post<Message>('send', { conversationId, body: item.body, clientId, ...(replyToId ? { replyToId } : {}) }))
  }
  let storagePath = extra.storagePath
  if (!storagePath) {
    if (!extra.uri || !files.exists(extra.uri)) return { ok: false, error: GONE }
    const sizeBytes = extra.sizeBytes || files.sizeOf(extra.uri)
    const where = await ask(() => api.post<files.UploadTarget>('upload-url', { conversationId, fileName: extra.fileName ?? 'file', sizeBytes }))
    if (!where || !where.ok) return where
    try {
      await files.upload(where.data, extra.uri, extra.mimeType ?? 'application/octet-stream', f => setProgress(clientId, f))
    } catch (e) {
      setProgress(clientId, null)
      if (e instanceof files.UploadLost) return null
      return { ok: false, error: e instanceof Error ? e.message : 'Upload failed. Try again.' }
    }
    storagePath = where.data.storagePath
    db.setOutboxExtra(clientId, { ...extra, storagePath, sizeBytes })
  }
  const common = { conversationId, storagePath, clientId, sizeBytes: extra.sizeBytes ?? 0, mimeType: extra.mimeType ?? '' }
  const res = item.kind === 'voice'
    ? await ask(() => api.post<Message>('send-voice', { ...common, durationMs: extra.durationMs ?? 0, peaks: extra.peaks ?? [], ...(replyToId ? { replyToId } : {}) }))
    : await ask(() => api.post<Message>('send-file', { ...common, fileName: extra.fileName ?? 'file', caption: item.body, width: extra.width ?? null, height: extra.height ?? null }))
  // The store no longer has it (or never did): the next try uploads it again.
  if (res && !res.ok && /upload not found/i.test(res.error)) db.setOutboxExtra(clientId, { ...extra, storagePath: undefined })
  if (res) setProgress(clientId, null)
  return res
}
/** Shown when the file itself is gone: no number of tries can send it. */
const GONE = 'The file is no longer on this phone.'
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
        const res = await deliver(item).finally(off)
        if (!res) {
          // Everything stays queued. Signed out, it waits for the person, not for a timer.
          if (!signedOut) flushIn(backoff(noAnswer++))
          return
        }
        noAnswer = 0
        if (res.ok) {
          // The file just sent is the kept copy of the stored one: it plays and shows without a download.
          if (item.extra.uri && res.data.attachments[0]) files.adopt(item.extra.uri, res.data.attachments[0])
          db.together(() => { db.addMessage(res.data); db.removeFromOutbox(item.clientId); noteOnList(res.data) })
          if (item.kind === 'voice' && item.extra.uri) files.remove(item.extra.uri)
          changed(null)
        } else if (res.error === GONE || item.attempts + 1 >= MAX_ATTEMPTS) {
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

// ── Things done to a message ────────────────────────────────────────────────

/** Read one message again and keep it, if this phone has it: after a reaction, which no event announces. */
export async function refreshMessage(messageId: string): Promise<void> {
  if (!db.hasMessage(messageId)) return
  const res = await ask(() => api.get<Message>(`message?id=${messageId}`))
  if (!res?.ok || !db.hasMessage(messageId)) return
  db.putMessages([res.data])
  changed(res.data.conversationId)
}

/**
 * Add my reaction, or take it back. It shows at once; if the server says no
 * (or cannot be reached) it is put back as it was, and the reason returned.
 */
export async function react(m: Message, emoji: string): Promise<string | null> {
  if (!me || m.local) return null
  const mine = me.employeeId
  const flip = () => {
    const kept = db.readMessage(m.id)
    if (!kept) return
    const all = { ...(kept.reactions ?? {}) }
    const who = all[emoji] ?? []
    const next = who.includes(mine) ? who.filter(id => id !== mine) : [...who, mine]
    if (next.length) all[emoji] = next; else delete all[emoji]
    db.putMessages([{ ...kept, reactions: all }])
    changed(m.conversationId)
  }
  flip()
  const res = await ask(() => api.post<null>('react', { messageId: m.id, emoji }))
  if (res?.ok) return null
  flip()
  return res ? res.error : 'No connection. Try again.'
}

/** I listened to this voice note: remembered here, and the sender is told. */
export function played(m: Message) {
  if (m.local || db.wasPlayed(m.id)) return
  db.markPlayed(m.id)
  changed(m.conversationId)
  if (m.senderId !== me?.employeeId) void ask(() => api.post('played', { messageId: m.id }))
}

/** Delete my message for everyone. The words on screen change once the server agrees. */
export async function deleteMessage(m: Message): Promise<string | null> {
  const res = await ask(() => api.post<null>('delete', { messageId: m.id }))
  if (!res) return 'No connection. Try again.'
  if (!res.ok) return res.error
  const kept = db.readMessage(m.id)
  if (kept) { db.putMessages([{ ...kept, deletedAt: new Date().toISOString(), body: '', attachments: [], reactions: {} }]); changed(m.conversationId) }
  return null
}

export async function editMessage(m: Message, body: string): Promise<string | null> {
  const text = body.trim()
  if (!text || text === m.body) return null
  const res = await ask(() => api.post<null>('edit', { messageId: m.id, body: text }))
  if (!res) return 'No connection. Try again.'
  if (!res.ok) return res.error
  const kept = db.readMessage(m.id)
  if (kept) { db.putMessages([{ ...kept, body: text, editedAt: new Date().toISOString() }]); changed(m.conversationId) }
  return null
}

/** Signing out or in as someone else: nothing planned for the last person may still run. */
export function stop() {
  for (const t of [listTimer, recheck, flushTimer]) if (t) clearTimeout(t)
  listTimer = recheck = flushTimer = null
  recheckRound = noAnswer = listReadAt = 0
  progress.clear()
  me = null; openChat = null; turn++
}
