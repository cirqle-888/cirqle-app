import * as SQLite from 'expo-sqlite'
import type { Conversation, Message } from './types'

/**
 * Everything the app shows is read from here first: the phone's own database.
 * The server is only asked for what changed. That is what lets the app open
 * at once, with or without a connection.
 */
const db = SQLite.openDatabaseSync('cirqle.db')

db.execSync(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY NOT NULL, sort TEXT NOT NULL, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, created_at TEXT NOT NULL, json TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS messages_by_chat ON messages (conversation_id, created_at);
  CREATE TABLE IF NOT EXISTS outbox (
    client_id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL, body TEXT NOT NULL,
    created_at TEXT NOT NULL, failed TEXT);
  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
`)

const sortKey = (c: Conversation) => `${c.pinned ? '1' : '0'}${c.lastMessage?.createdAt ?? ''}`

export function saveConversations(list: Conversation[]) {
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM conversations')
    for (const c of list) db.runSync('INSERT OR REPLACE INTO conversations (id, sort, json) VALUES (?, ?, ?)', c.id, sortKey(c), JSON.stringify(c))
  })
}
export function patchConversation(c: Conversation) {
  db.runSync('INSERT OR REPLACE INTO conversations (id, sort, json) VALUES (?, ?, ?)', c.id, sortKey(c), JSON.stringify(c))
}
export function readConversations(): Conversation[] {
  return db.getAllSync<{ json: string }>('SELECT json FROM conversations ORDER BY sort DESC').map(r => JSON.parse(r.json))
}

export function saveMessages(list: Message[]) {
  if (!list.length) return
  db.withTransactionSync(() => {
    for (const m of list) db.runSync('INSERT OR REPLACE INTO messages (id, conversation_id, created_at, json) VALUES (?, ?, ?, ?)', m.id, m.conversationId, m.createdAt, JSON.stringify(m))
  })
}
/** Newest `limit` messages of a chat, oldest first, with what is still waiting to be sent. */
export function readMessages(conversationId: string, limit = 200): Message[] {
  const kept = db.getAllSync<{ json: string }>(
    'SELECT json FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?', conversationId, limit,
  ).map(r => JSON.parse(r.json) as Message).reverse()
  const have = new Set(kept.map(m => m.id))
  const waiting = readOutbox(conversationId).filter(o => !have.has(o.clientId)).map(o => o.asMessage)
  return [...kept, ...waiting]
}
export function oldestKept(conversationId: string): string | null {
  return db.getFirstSync<{ c: string }>('SELECT MIN(created_at) AS c FROM messages WHERE conversation_id = ?', conversationId)?.c ?? null
}

export interface OutboxItem { clientId: string; conversationId: string; body: string; createdAt: string; failed: string | null; asMessage: Message }
let outboxOwner = { employeeId: '', cqid: '' }
export const setOutboxOwner = (me: { employeeId: string; cqid: string }) => { outboxOwner = me }

export function addToOutbox(clientId: string, conversationId: string, body: string) {
  db.runSync('INSERT OR REPLACE INTO outbox (client_id, conversation_id, body, created_at, failed) VALUES (?, ?, ?, ?, NULL)',
    clientId, conversationId, body, new Date().toISOString())
}
export function readOutbox(conversationId?: string): OutboxItem[] {
  const rows = conversationId
    ? db.getAllSync<any>('SELECT * FROM outbox WHERE conversation_id = ? ORDER BY created_at', conversationId)
    : db.getAllSync<any>('SELECT * FROM outbox ORDER BY created_at')
  return rows.map(r => ({
    clientId: r.client_id, conversationId: r.conversation_id, body: r.body, createdAt: r.created_at, failed: r.failed,
    asMessage: {
      id: r.client_id, conversationId: r.conversation_id, senderId: outboxOwner.employeeId, senderCqid: outboxOwner.cqid,
      body: r.body, kind: 'text', createdAt: r.created_at, editedAt: null, deletedAt: null,
      attachments: [], readerIds: [], deliveredIds: [], local: r.failed ? 'failed' : 'sending',
    },
  }))
}
export const removeFromOutbox = (clientId: string) => { db.runSync('DELETE FROM outbox WHERE client_id = ?', clientId) }
export const failInOutbox = (clientId: string, why: string) => { db.runSync('UPDATE outbox SET failed = ? WHERE client_id = ?', why, clientId) }
export const retryInOutbox = (clientId: string) => { db.runSync('UPDATE outbox SET failed = NULL WHERE client_id = ?', clientId) }

export const kvGet = (k: string) => db.getFirstSync<{ v: string }>('SELECT v FROM kv WHERE k = ?', k)?.v ?? null
export const kvSet = (k: string, v: string) => { db.runSync('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, v) }

/** Sign out: nothing of this person stays on the phone. */
export function wipe() {
  db.execSync('DELETE FROM conversations; DELETE FROM messages; DELETE FROM outbox; DELETE FROM kv;')
}
