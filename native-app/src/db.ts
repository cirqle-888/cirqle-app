import * as SQLite from 'expo-sqlite'
import type { Conversation, Me, Message, OutboxExtra, OutboxKind } from './types'

/**
 * Everything the app shows is read from here first: the phone's own database.
 * The server is only asked for what changed. That is what lets the app open
 * at once, with or without a connection.
 */
const db = SQLite.openDatabaseSync('cirqle.db')
db.execSync('PRAGMA journal_mode = WAL;')

/**
 * The database's own versions. An update of the app runs the steps this phone
 * has not had yet. Never change a step that has shipped: add one at the end.
 */
const STEPS = [
  // 1: app 0.1
  `CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY NOT NULL, sort TEXT NOT NULL, json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, created_at TEXT NOT NULL, json TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS messages_by_chat ON messages (conversation_id, created_at);
   CREATE TABLE IF NOT EXISTS outbox (
     client_id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, body TEXT NOT NULL,
     created_at TEXT NOT NULL, failed TEXT);
   CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);`,
  // 2: one position for all chats, how far back each chat is whole, and an
  // outbox that knows who wrote a message and when to try again.
  `CREATE TABLE chat_state (conversation_id TEXT PRIMARY KEY NOT NULL, floor TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0);
   ALTER TABLE outbox ADD COLUMN sender_id TEXT;
   ALTER TABLE outbox ADD COLUMN sender_cqid TEXT;
   ALTER TABLE outbox ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE outbox ADD COLUMN next_try_at INTEGER NOT NULL DEFAULT 0;
   UPDATE outbox SET sender_id = (SELECT json_extract(v, '$.employeeId') FROM kv WHERE k = 'me'),
                     sender_cqid = (SELECT json_extract(v, '$.cqid') FROM kv WHERE k = 'me');
   DELETE FROM kv WHERE k LIKE 'sync:%';`,
  // 3: an outbox that also holds voice notes, pictures and files, and which
  // voice notes of others this person has listened to.
  `ALTER TABLE outbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
   ALTER TABLE outbox ADD COLUMN extra TEXT;
   CREATE TABLE played (message_id TEXT PRIMARY KEY NOT NULL);`,
]
{
  const at = db.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
  for (let v = at; v < STEPS.length; v++) {
    db.withTransactionSync(() => { db.execSync(STEPS[v]); db.execSync(`PRAGMA user_version = ${v + 1}`) })
  }
}

/** Several changes that must all be kept, or none of them. */
export const together = (work: () => void) => db.withTransactionSync(work)

// ── Chats ───────────────────────────────────────────────────────────────────

const sortKey = (c: Conversation) => `${c.pinned ? '1' : '0'}${c.lastMessage?.createdAt ?? ''}`

/** The whole list, as the server has it now: only rows that differ are written. */
export function saveConversations(list: Conversation[]) {
  db.withTransactionSync(() => {
    const kept = new Map(db.getAllSync<{ id: string; json: string }>('SELECT id, json FROM conversations').map(r => [r.id, r.json]))
    for (const c of list) {
      const json = JSON.stringify(c)
      if (kept.get(c.id) !== json) putConversation(c, json)
      kept.delete(c.id)
    }
    for (const id of kept.keys()) db.runSync('DELETE FROM conversations WHERE id = ?', id)
  })
}
export function putConversation(c: Conversation, json = JSON.stringify(c)) {
  db.runSync('INSERT OR REPLACE INTO conversations (id, sort, json) VALUES (?, ?, ?)', c.id, sortKey(c), json)
}
export function readConversation(id: string): Conversation | null {
  const row = db.getFirstSync<{ json: string }>('SELECT json FROM conversations WHERE id = ?', id)
  return row ? JSON.parse(row.json) : null
}
export function readConversations(): Conversation[] {
  return db.getAllSync<{ json: string }>('SELECT json FROM conversations ORDER BY sort DESC').map(r => JSON.parse(r.json))
}

// ── Messages ────────────────────────────────────────────────────────────────

/**
 * How far back this phone has a chat with nothing missing: every message from
 * `floor` to now is here. `complete`: there is nothing older on the server.
 * No state: whatever is kept may have gaps, so opening the chat reads it afresh.
 */
export interface ChatState { floor: string; complete: boolean }
export function chatState(conversationId: string): ChatState | null {
  const r = db.getFirstSync<{ floor: string; complete: number }>('SELECT floor, complete FROM chat_state WHERE conversation_id = ?', conversationId)
  return r ? { floor: r.floor, complete: r.complete === 1 } : null
}
export function setChatState(conversationId: string, s: ChatState) {
  db.runSync('INSERT OR REPLACE INTO chat_state (conversation_id, floor, complete) VALUES (?, ?, ?)', conversationId, s.floor, s.complete ? 1 : 0)
}
/** Nothing kept can be trusted to be whole any more. It still shows until each chat is read again. */
export const distrustChats = () => { db.runSync('DELETE FROM chat_state') }
export function dropChat(conversationId: string) {
  db.runSync('DELETE FROM messages WHERE conversation_id = ?', conversationId)
  db.runSync('DELETE FROM chat_state WHERE conversation_id = ?', conversationId)
}

export function putMessages(list: Message[]) {
  for (const m of list) db.runSync('INSERT OR REPLACE INTO messages (id, conversation_id, created_at, json) VALUES (?, ?, ?, ?)', m.id, m.conversationId, m.createdAt, JSON.stringify(m))
}
/** Keeps a message only if this phone does not have it yet (what is here may be newer). */
export function addMessage(m: Message) {
  db.runSync('INSERT OR IGNORE INTO messages (id, conversation_id, created_at, json) VALUES (?, ?, ?, ?)', m.id, m.conversationId, m.createdAt, JSON.stringify(m))
}
export const hasMessage = (id: string) => db.getFirstSync('SELECT 1 FROM messages WHERE id = ?', id) !== null
export function readMessage(id: string): Message | null {
  const r = db.getFirstSync<{ json: string }>('SELECT json FROM messages WHERE id = ?', id)
  return r ? JSON.parse(r.json) : null
}
export const removeMessage = (id: string) => { db.runSync('DELETE FROM messages WHERE id = ?', id) }
export const removeMessagesBefore = (conversationId: string, createdAt: string) => {
  db.runSync('DELETE FROM messages WHERE conversation_id = ? AND created_at < ?', conversationId, createdAt)
}
export const newestKept = (conversationId: string) =>
  db.getFirstSync<{ c: string | null }>('SELECT MAX(created_at) AS c FROM messages WHERE conversation_id = ?', conversationId)?.c ?? null
export const countMessages = (conversationId: string) =>
  db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', conversationId)?.n ?? 0

// A message that has not changed is handed out as the very same object each
// time, so a chat of sixty bubbles redraws only the one that changed.
const handedOut = new Map<string, { json: string; m: Message }>()
function same(r: { id: string; json: string }): Message {
  const had = handedOut.get(r.id)
  if (had && had.json === r.json) return had.m
  if (handedOut.size > 3000) handedOut.clear()
  const m = JSON.parse(r.json) as Message
  handedOut.set(r.id, { json: r.json, m })
  return m
}

/** Newest `limit` messages of a chat, oldest first, with what is still waiting to be sent. */
export function readMessages(conversationId: string, limit: number): Message[] {
  const kept = db.getAllSync<{ id: string; json: string }>(
    'SELECT id, json FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?', conversationId, limit,
  ).map(same).reverse()
  const have = new Set(kept.map(m => m.id))
  const waiting = readOutbox(conversationId).filter(o => !have.has(o.clientId)).map(o => o.asMessage)
  return [...kept, ...waiting]
}

// ── Outbox ──────────────────────────────────────────────────────────────────

export interface OutboxItem {
  clientId: string; conversationId: string; senderId: string | null; body: string; createdAt: string
  failed: string | null; attempts: number; nextTryAt: number; kind: OutboxKind; extra: OutboxExtra; asMessage: Message
}
interface OutboxRow {
  client_id: string; conversation_id: string; sender_id: string | null; sender_cqid: string | null; body: string
  created_at: string; failed: string | null; attempts: number; next_try_at: number; kind: string; extra: string | null
}

export function addToOutbox(clientId: string, conversationId: string, body: string, me: Me, kind: OutboxKind = 'text', extra: OutboxExtra = {}) {
  db.runSync('INSERT OR REPLACE INTO outbox (client_id, conversation_id, body, created_at, failed, sender_id, sender_cqid, kind, extra) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)',
    clientId, conversationId, body, new Date().toISOString(), me.employeeId, me.cqid, kind, JSON.stringify(extra))
}
export const setOutboxExtra = (clientId: string, extra: OutboxExtra) => {
  db.runSync('UPDATE outbox SET extra = ? WHERE client_id = ?', JSON.stringify(extra), clientId)
}
const outboxKind = (k: string): OutboxKind => (k === 'voice' || k === 'file' ? k : 'text')
export function readOutbox(conversationId?: string): OutboxItem[] {
  const rows = conversationId
    ? db.getAllSync<OutboxRow>('SELECT * FROM outbox WHERE conversation_id = ? ORDER BY created_at, rowid', conversationId)
    : db.getAllSync<OutboxRow>('SELECT * FROM outbox ORDER BY created_at, rowid')
  return rows.map((r) => {
    const kind = outboxKind(r.kind)
    const extra: OutboxExtra = r.extra ? JSON.parse(r.extra) : {}
    return {
      clientId: r.client_id, conversationId: r.conversation_id, senderId: r.sender_id, body: r.body, createdAt: r.created_at,
      failed: r.failed, attempts: r.attempts, nextTryAt: r.next_try_at, kind, extra,
      // How it shows in the chat until the server has it: with the file from this phone.
      asMessage: {
        id: r.client_id, conversationId: r.conversation_id, senderId: r.sender_id, senderCqid: r.sender_cqid,
        body: r.body, kind, createdAt: r.created_at, editedAt: null, deletedAt: null,
        attachments: kind === 'text' ? [] : [{
          id: r.client_id, fileName: extra.fileName ?? 'file', mimeType: extra.mimeType ?? null, url: null,
          sizeBytes: extra.sizeBytes ?? null, width: extra.width ?? null, height: extra.height ?? null, localUri: extra.uri,
        }],
        readerIds: [], deliveredIds: [], reactions: {}, playedByIds: [],
        metadata: {
          ...(kind === 'voice' ? { durationMs: extra.durationMs ?? 0, peaks: extra.peaks ?? [] } : {}),
          ...(extra.replyTo ? { replyTo: extra.replyTo } : {}),
        },
        local: r.failed ? 'failed' : 'sending',
      },
    }
  })
}
export const removeFromOutbox = (clientId: string) => { db.runSync('DELETE FROM outbox WHERE client_id = ?', clientId) }
export const failInOutbox = (clientId: string, why: string) => { db.runSync('UPDATE outbox SET failed = ? WHERE client_id = ?', why, clientId) }
export const delayInOutbox = (clientId: string, attempts: number, nextTryAt: number) => {
  db.runSync('UPDATE outbox SET attempts = ?, next_try_at = ? WHERE client_id = ?', attempts, nextTryAt, clientId)
}
export const retryInOutbox = (clientId: string) => {
  db.runSync('UPDATE outbox SET failed = NULL, attempts = 0, next_try_at = 0 WHERE client_id = ?', clientId)
}

// ── Voice notes listened to ─────────────────────────────────────────────────

export const markPlayed = (messageId: string) => { db.runSync('INSERT OR IGNORE INTO played (message_id) VALUES (?)', messageId) }
export const wasPlayed = (messageId: string) => db.getFirstSync('SELECT 1 FROM played WHERE message_id = ?', messageId) !== null

// ── Small values ────────────────────────────────────────────────────────────

export const kvGet = (k: string) => db.getFirstSync<{ v: string }>('SELECT v FROM kv WHERE k = ?', k)?.v ?? null
export const kvSet = (k: string, v: string) => { db.runSync('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, v) }

/** The sign-in was refused: the chats leave the phone, what was written and not sent stays for the same person. */
export function forgetChats() {
  db.withTransactionSync(() => db.execSync("DELETE FROM conversations; DELETE FROM messages; DELETE FROM chat_state; DELETE FROM played; DELETE FROM kv;"))
}
/** Sign out: nothing of this person stays on the phone. */
export function wipe() {
  db.withTransactionSync(() => db.execSync('DELETE FROM conversations; DELETE FROM messages; DELETE FROM chat_state; DELETE FROM outbox; DELETE FROM played; DELETE FROM kv;'))
}
