'use client'

/**
 * The chat outbox, joined to the real things: the device's storage
 * (IndexedDB, which keeps a voice recording as it is), the connection, and the
 * server calls that send a message. The rules are in outbox.ts.
 *
 * One outbox for the page. It is started by the chat screen for the person
 * signed in, keeps going while another part of the app is open, and is emptied
 * on sign-out.
 */

import { useMemo, useSyncExternalStore } from 'react'
import { isNetworkError } from '@/lib/errors/network'
import { isStaleBuildError, reloadForNewBuild } from '@/lib/errors/stale-build'
import { checkOnline, isOnlineCached, onNetworkChange } from '@/lib/offline/network'
import { sendFileMessage, sendMessage, sendVoiceMessage, type ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'
import { PENDING_PREFIX } from './merge-messages'
import { createOutbox, outboxFor, type OutboxItem, type OutboxStore, type SendOutcome } from './outbox'
import { prepareChatImage } from './shrink-image'
import { uploadChatFile } from './upload-attachment'
import { voiceFileName } from './voice-recording'

const DB_NAME = 'cirqle-chat-outbox'
const STORE = 'items'
const CHANNEL = 'cirqle-chat-outbox'

// ── The device's copy ────────────────────────────────────────────────────────

function open(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return }
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch { resolve(null) }
  })
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | null> {
  return open().then(db => new Promise<T | null>(resolve => {
    if (!db) { resolve(null); return }
    try {
      const tx = db.transaction(STORE, mode)
      const req = work(tx.objectStore(STORE))
      tx.oncomplete = () => { db.close(); resolve(req ? (req.result as T) ?? null : null) }
      tx.onerror = tx.onabort = () => { db.close(); resolve(null) }
    } catch { try { db.close() } catch { /* already closed */ } resolve(null) }
  }))
}

/** Nothing is written while an admin views as someone else (as with the kept messages). */
let persist = true
let channel: BroadcastChannel | null = null
const tellOtherTabs = () => { try { channel?.postMessage('changed') } catch { /* closed */ } }

const deviceStore: OutboxStore = {
  async load(owner) {
    if (!persist) return []
    const rows = (await run<OutboxItem[]>('readonly', s => s.getAll() as IDBRequest<OutboxItem[]>)) ?? []
    // Another person's unsent messages (a shared computer) are removed, never shown or sent.
    const others = rows.filter(r => r.owner !== owner)
    if (others.length) await run('readwrite', s => { for (const r of others) s.delete(r.id) })
    return rows.filter(r => r.owner === owner)
  },
  async put(item) {
    if (!persist) return
    await run('readwrite', s => { s.put(item) })
    tellOtherTabs()
  },
  async remove(id) {
    if (!persist) return
    await run('readwrite', s => { s.delete(id) })
    tellOtherTabs()
  },
}

/** Is it still in the device's copy? Another tab may have sent it meanwhile. */
async function stillWaiting(id: string): Promise<boolean> {
  if (!persist || typeof indexedDB === 'undefined') return true
  const db = await open()
  if (!db) return true
  db.close()
  return (await run<IDBValidKey | undefined>('readonly', s => s.getKey(id))) != null
}

// ── Sending ──────────────────────────────────────────────────────────────────

/** An upload that failed for lack of a connection says so (see uploadChatFile). */
const neverArrived = (error: unknown): boolean =>
  isNetworkError(error) || (!!error && typeof error === 'object' && (error as { network?: unknown }).network === true)
  // The browser knows it is offline: whatever the wording, the request went nowhere.
  || (typeof navigator !== 'undefined' && navigator.onLine === false)

async function send(item: OutboxItem, keep: (patch: Partial<OutboxItem>) => void): Promise<SendOutcome<ChatMessage>> {
  if (!(await stillWaiting(item.id))) return { ok: false, gone: true }
  if (item.kind === 'voice') {
    const voice = item.voice
    if (!voice?.blob) return { ok: false, error: 'The recording is no longer on this device.' }
    let storagePath = voice.storagePath ?? null
    if (!storagePath) {
      storagePath = await uploadChatFile({
        conversationId: item.conversationId, file: voice.blob,
        fileName: voiceFileName(voice.mimeType, item.createdAt.slice(0, 10)),
      })
      keep({ voice: { ...voice, storagePath } })
    }
    const res = await sendVoiceMessage({
      conversationId: item.conversationId, storagePath, durationMs: voice.durationMs, peaks: voice.peaks,
      mimeType: voice.mimeType, sizeBytes: voice.blob.size, replyToId: item.replyToId, clientId: item.id,
      asEmployeeId: item.sendAs?.employeeId ?? null, focusThreadId: item.focus?.threadId ?? null,
    })
    if (res.ok) return { ok: true, message: res.data }
    // The stored sound may be what was wrong: the next try sends it afresh.
    keep({ voice: { ...voice, storagePath: null } })
    return { ok: false, error: res.error }
  }
  if (item.kind === 'file') {
    const file = item.file
    if (!file?.blob) return { ok: false, error: 'The file is no longer on this device.' }
    let up = file.uploaded ?? null
    if (!up) {
      // Made small here, as a picture sent with a connection is (shrink-image).
      const source = file.blob instanceof File ? file.blob : new File([file.blob], file.name, { type: file.mimeType })
      const prepared = await prepareChatImage(source)
      const storagePath = await uploadChatFile({ conversationId: item.conversationId, file: prepared.file, fileName: prepared.file.name })
      const original = file.keepOriginal ? prepared.original ?? null : null
      const originalStoragePath = original
        ? await uploadChatFile({ conversationId: item.conversationId, file: original, fileName: original.name })
        : null
      up = {
        storagePath, fileName: prepared.file.name, mimeType: prepared.file.type || null, sizeBytes: prepared.file.size,
        originalStoragePath, originalSizeBytes: original ? original.size : null,
        width: prepared.width ?? null, height: prepared.height ?? null,
      }
      keep({ file: { ...file, uploaded: up } })
    }
    const res = await sendFileMessage({
      conversationId: item.conversationId, storagePath: up.storagePath, fileName: up.fileName, mimeType: up.mimeType,
      sizeBytes: up.sizeBytes, caption: item.body, originalStoragePath: up.originalStoragePath,
      originalSizeBytes: up.originalSizeBytes, width: up.width, height: up.height, clientId: item.id,
      focusThreadId: item.focus?.threadId ?? null,
    })
    if (res.ok) return { ok: true, message: res.data }
    keep({ file: { ...file, uploaded: null } })
    return { ok: false, error: res.error }
  }
  const res = await sendMessage(item.conversationId, item.body, { parentId: item.parentId ?? null, replyToId: item.replyToId, urgent: item.urgent, clientId: item.id, asEmployeeId: item.sendAs?.employeeId ?? null, focusThreadId: item.focus?.threadId ?? null })
  return res.ok ? { ok: true, message: res.data } : { ok: false, error: res.error }
}

/** Said on a message that could not go because this window is from before an update. */
export const UPDATED_NOT_SENT = 'Cirqle was updated while this window was open. Reload the app, then tap the message to send it again.'

/**
 * A deploy went live while this window was open: its server calls name the
 * old build and the server no longer knows them ("Server Action … was not
 * found"). That is not the server saying "no" — nothing was saved. The
 * message stays waiting on the device, the page reloads itself, and the new
 * page sends it. Only if a reload just happened (and did not help), or the
 * message is not kept on this device, is it marked "not sent", in plain words.
 */
async function sendOrReload(item: OutboxItem, keep: (patch: Partial<OutboxItem>) => void): Promise<SendOutcome<ChatMessage>> {
  try {
    return await send(item, keep)
  } catch (error) {
    if (!isStaleBuildError(error)) throw error
    if (persist && reloadForNewBuild()) throw Object.assign(new Error(UPDATED_NOT_SENT), { network: true })
    return { ok: false, error: UPDATED_NOT_SENT }
  }
}

type SentListener = (item: OutboxItem, message: ChatMessage) => void
const sentListeners = new Set<SentListener>()

const outbox = createOutbox<ChatMessage>({
  store: deviceStore,
  send: sendOrReload,
  isOnline: isOnlineCached,
  isTransportError: neverArrived,
  onSent: (item, message) => { sentListeners.forEach(l => { try { l(item, message) } catch { /* its own problem */ } }) },
})

// ── The page ─────────────────────────────────────────────────────────────────

let owner: string | null = null
let wired = false

function wire() {
  if (wired || typeof window === 'undefined') return
  wired = true
  onNetworkChange(online => { if (online) void outbox.flush() })
  void checkOnline().then(online => { if (online) void outbox.flush() })
  // Back in front: a phone often learns its connection is back only now.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void outbox.flush() })
  window.addEventListener('focus', () => { void outbox.flush() })
  try {
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
    if (channel) channel.onmessage = () => { if (owner && persist) void outbox.sync(owner) }
  } catch { channel = null }
}

/** Start (or carry on) the outbox of the person signed in. */
export function startOutbox(employeeId: string, opts: { keepOnDevice?: boolean } = {}): void {
  if (typeof window === 'undefined' || !employeeId) return
  persist = opts.keepOnDevice !== false
  wire()
  if (owner !== employeeId) { owner = employeeId; outbox.reset() }
  void outbox.load(employeeId)
}

/** Told when a waiting message has been saved by the server. */
export function onOutboxSent(listener: SentListener): () => void {
  sentListeners.add(listener)
  return () => { sentListeners.delete(listener) }
}

export const queueOutboxMessage = (item: Omit<OutboxItem, 'state' | 'attempts' | 'error'>): OutboxItem => outbox.enqueue(item)
export const retryOutboxMessage = (id: string): void => outbox.retry(id)
export const discardOutboxMessage = (id: string): void => outbox.discard(id)
export const flushOutbox = (): Promise<void> => outbox.flush()

/** Remove every unsent message — on sign-out. */
export function clearOutbox(): Promise<void> {
  owner = null
  outbox.reset()
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(); return }
      const req = indexedDB.deleteDatabase(DB_NAME)
      req.onsuccess = req.onerror = req.onblocked = () => { tellOtherTabs(); resolve() }
    } catch { resolve() }
  })
}

// ── On screen ────────────────────────────────────────────────────────────────

/** What a waiting message carries so its bubble can say where it stands. */
export interface OutboxMark { state: OutboxItem['state']; error: string | null }
export function outboxMark(m: Pick<ChatMessage, 'metadata'>): OutboxMark | null {
  const mark = m.metadata?.outbox as OutboxMark | undefined
  return mark && typeof mark === 'object' && typeof mark.state === 'string' ? mark : null
}

/** A recording's address for its own bubble, made once and let go when the message has gone. */
const blobUrls = new Map<string, string>()
function blobUrl(item: OutboxItem): string | null {
  const blob = item.voice?.blob ?? item.file?.blob
  if (!blob || typeof URL === 'undefined' || !URL.createObjectURL) return null
  let url = blobUrls.get(item.id)
  if (!url) { url = URL.createObjectURL(blob); blobUrls.set(item.id, url) }
  return url
}
outbox.subscribe(() => {
  if (!blobUrls.size) return
  const waiting = new Set(outbox.items().map(i => i.id))
  for (const [id, url] of blobUrls) {
    if (waiting.has(id)) continue
    blobUrls.delete(id)
    // A moment later: the bubble may still be playing from it as the saved row takes over.
    setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* gone */ } }, 60_000)
  }
})

/** The bubble of a message that has not gone yet. */
export function outboxRow(item: OutboxItem, me: { employeeId: string; cqid: string }): ChatMessage {
  const voice = item.kind === 'voice' ? item.voice : undefined
  return {
    id: PENDING_PREFIX + item.id,
    conversationId: item.conversationId,
    // Sent for someone: the bubble is theirs, with the note that it was me.
    senderId: item.sendAs?.employeeId ?? me.employeeId, senderName: null, senderCqid: item.sendAs?.cqid ?? me.cqid,
    ...(item.sendAs ? { onBehalf: { byId: me.employeeId, byCqid: me.cqid } } : {}),
    body: item.body, kind: item.kind,
    createdAt: item.createdAt, editedAt: null, deletedAt: null, parentId: item.parentId ?? null,
    metadata: {
      ...(item.replyTo ? { replyTo: item.replyTo } : {}),
      ...(item.urgent ? { urgent: true } : {}),
      ...(item.focus && !item.parentId ? { focus: item.focus } : {}),
      ...(voice ? { durationMs: voice.durationMs, peaks: voice.peaks, transcript: null, transcriptStatus: null } : {}),
      outbox: { state: item.state, error: item.error ?? null } satisfies OutboxMark,
    },
    replyCount: 0, reactions: {},
    attachments: voice ? [{
      id: PENDING_PREFIX + item.id, fileName: voiceFileName(voice.mimeType, item.createdAt.slice(0, 10)),
      mimeType: voice.mimeType, sizeBytes: voice.blob?.size ?? null, url: blobUrl(item),
    }] : item.kind === 'file' && item.file ? [{
      id: PENDING_PREFIX + item.id, fileName: item.file.name,
      mimeType: item.file.mimeType || null, sizeBytes: item.file.blob?.size ?? null, url: blobUrl(item),
    }] : [],
    readerIds: [], deliveredIds: [], playedByIds: [],
  }
}

const noItems: readonly OutboxItem[] = []
const subscribe = (listener: () => void) => outbox.subscribe(listener)
const snapshot = () => outbox.items()
const serverSnapshot = () => noItems

/** Every message waiting on this device. */
export function useOutbox(): readonly OutboxItem[] {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot)
}

/** The waiting messages of one chat (or, given its first message, of one thread), as bubbles, oldest first. */
export function useOutboxRows(conversationId: string | null | undefined, me: { employeeId: string; cqid: string }, parentId: string | null = null): ChatMessage[] {
  const items = useOutbox()
  const { employeeId, cqid } = me
  return useMemo(
    () => outboxFor(items, conversationId, parentId).filter(i => i.owner === employeeId).map(i => outboxRow(i, { employeeId, cqid })),
    [items, conversationId, parentId, employeeId, cqid],
  )
}

/** Did this error mean the request never reached the server (so the message is worth keeping for later)? */
export const sendNeverArrived = (error: unknown): boolean => neverArrived(error)
