/**
 * The chat outbox: messages written with no connection, sent when it returns.
 *
 * WHY: a messenger never refuses a message. Typed or recorded with no
 * connection (a lift, a basement, a flight), it goes on screen at once with a
 * clock, is kept on the device, and leaves by itself — in the order it was
 * written — when the connection is back. It used to be handed back to the box
 * ("no connection, try again"), and a voice note was simply lost.
 *
 * The rules, kept pure here so they can be tested without a browser:
 *   · one message at a time, oldest first, so a chat reads in the order written;
 *   · a request that never reached the server (no connection) is tried again,
 *     for as long as it takes, waiting a little longer each time — the message
 *     keeps its clock;
 *   · an answer of "no" from the server (no longer in the chat, the quoted
 *     message is gone, signed out) marks the message "not sent": it stays on
 *     screen to be sent again with a tap, or deleted, and the ones behind it
 *     still go;
 *   · every message carries its own id, chosen here, so the same message
 *     arriving twice (the answer was lost, two tabs) is stored once.
 *
 * Storage, the network and the server calls are handed in (see
 * outbox-runtime.ts for the real ones).
 */

export type OutboxState = 'queued' | 'sending' | 'failed'

export interface OutboxVoice {
  blob: Blob
  mimeType: string
  durationMs: number
  peaks: number[]
  /** Where the recording was stored, once uploaded: a later try does not send the sound again. */
  storagePath?: string | null
}

/** A picture or file waiting to go. */
export interface OutboxFile {
  blob: Blob
  name: string
  mimeType: string
  /** Send the untouched picture as well as the small one (full quality was asked for). */
  keepOriginal?: boolean
  /** What has already been stored, so a later try does not send the file again. */
  uploaded?: {
    storagePath: string; fileName: string; mimeType: string | null; sizeBytes: number
    originalStoragePath: string | null; originalSizeBytes: number | null
    width: number | null; height: number | null
  } | null
}

/** Bigger than this, a file is not kept for later: it would fill the device's storage. */
export const OUTBOX_MAX_FILE_BYTES = 50 * 1024 * 1024

export interface OutboxItem {
  /** The id the message will have once it is saved. */
  id: string
  /** Whose message it is: one person's outbox is never shown to, or sent as, another. */
  owner: string
  conversationId: string
  kind: 'text' | 'voice' | 'file'
  /** A reply inside a thread: the message the thread hangs from. */
  parentId?: string | null
  /** When it was written (ISO). */
  createdAt: string
  body: string
  replyToId: string | null
  /** What the quote above the bubble shows while it waits (the server writes its own on saving). */
  replyTo?: Record<string, unknown> | null
  urgent?: boolean
  /**
   * Sent on this person's behalf (lib/chat/send-as). `owner` above stays the
   * person who wrote it on this device; the server checks, when the message
   * finally leaves, that this person still allows it.
   */
  sendAs?: { employeeId: string; cqid: string } | null
  /** The work the client chat was talking about when this was written (lib/chat/focus). */
  focus?: { threadId: string; label: string } | null
  voice?: OutboxVoice
  file?: OutboxFile
  state: OutboxState
  /** Tries that never reached the server. */
  attempts: number
  /** Why it was not sent, in the server's words. */
  error?: string | null
}

export type SendOutcome<M> =
  | { ok: true; message: M }
  | { ok: false; error: string }
  /** Nothing left to do and nothing to say: another tab has already sent it. */
  | { ok: false; gone: true }

export interface OutboxStore {
  load: (owner: string) => Promise<OutboxItem[]>
  put: (item: OutboxItem) => Promise<void>
  remove: (id: string) => Promise<void>
}

export interface OutboxDeps<M> {
  store: OutboxStore
  /**
   * Send one message. Resolves with the server's answer; THROWS when the
   * request never arrived. `keep` records progress worth keeping between
   * tries (a voice note's upload).
   */
  send: (item: OutboxItem, keep: (patch: Partial<OutboxItem>) => void) => Promise<SendOutcome<M>>
  isOnline: () => boolean | Promise<boolean>
  /** Did this error mean "never reached the server"? Anything else is an answer of "no". */
  isTransportError: (error: unknown) => boolean
  onSent?: (item: OutboxItem, message: M) => void
  onFailed?: (item: OutboxItem) => void
  /** How long to wait before trying again, after `failures` tries in a row that did not arrive. */
  backoff?: (failures: number) => number
  schedule?: (fn: () => void, ms: number) => void
}

export interface Outbox {
  /** Bring in what this person left unsent on this device, and start sending. */
  load: (owner: string) => Promise<void>
  /** Match the device's copy again (another tab sent or added something). */
  sync: (owner: string) => Promise<void>
  enqueue: (item: Omit<OutboxItem, 'state' | 'attempts' | 'error'>) => OutboxItem
  /** Send a "not sent" message again. */
  retry: (id: string) => void
  /** Delete a message that has not gone yet. */
  discard: (id: string) => void
  flush: () => Promise<void>
  items: () => readonly OutboxItem[]
  subscribe: (listener: () => void) => () => void
  /** Forget everything held in memory (sign-out, another person). The device's copy is the store's to clear. */
  reset: () => void
}

export const NOT_SENT = 'Not sent.'
/** 2 s, 4 s, 8 s … at most a minute between tries. */
export const outboxBackoff = (failures: number): number => Math.min(60_000, 1000 * 2 ** Math.min(failures, 6))

const byWritten = (a: OutboxItem, b: OutboxItem) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)

/**
 * The unsent messages of one chat, oldest first: those of the chat itself,
 * or, given a thread's first message, the replies waiting in that thread.
 */
export function outboxFor(items: readonly OutboxItem[], conversationId: string | null | undefined, parentId: string | null = null): OutboxItem[] {
  if (!conversationId) return []
  return items.filter(i => i.conversationId === conversationId && (i.parentId ?? null) === parentId)
}

export function createOutbox<M>(deps: OutboxDeps<M>): Outbox {
  const backoff = deps.backoff ?? outboxBackoff
  const schedule = deps.schedule ?? ((fn, ms) => { setTimeout(fn, ms) })
  const listeners = new Set<() => void>()
  let items: OutboxItem[] = []
  let flushing = false
  let again = false
  let failures = 0
  let retryPlanned = false

  const set = (next: OutboxItem[]) => {
    items = next
    listeners.forEach(l => { try { l() } catch { /* a listener's own problem */ } })
  }
  const find = (id: string) => items.find(i => i.id === id)
  const save = (item: OutboxItem | undefined) => { if (item) void deps.store.put(item).catch(() => {}) }
  const patch = (id: string, change: Partial<OutboxItem>) => {
    if (!find(id)) return
    set(items.map(i => (i.id === id ? { ...i, ...change } : i)))
    save(find(id))
  }
  const drop = (id: string) => {
    if (find(id)) set(items.filter(i => i.id !== id))
    void deps.store.remove(id).catch(() => {})
  }

  async function read(owner: string): Promise<OutboxItem[]> {
    try {
      const rows = await deps.store.load(owner)
      return (Array.isArray(rows) ? rows : []).filter(r => r && r.owner === owner && typeof r.id === 'string')
        // "Sending" when the app was closed: whether it arrived is not known. Sent
        // again, the server keeps one (the message carries its own id).
        .map(r => (r.state === 'sending' ? { ...r, state: 'queued' as const } : r))
    } catch { return [] }
  }

  async function load(owner: string) {
    const kept = await read(owner)
    const have = new Set(kept.map(i => i.id))
    // Anything written while the device's copy was being read stays.
    set([...kept, ...items.filter(i => i.owner === owner && !have.has(i.id))].sort(byWritten))
    void flush()
  }

  async function sync(owner: string) {
    const kept = await read(owner)
    const have = new Set(kept.map(i => i.id))
    const mine = new Map(items.map(i => [i.id, i]))
    // What this tab is sending right now is its own business; the rest follows the device.
    const busy = items.filter(i => i.state === 'sending' && !have.has(i.id))
    set([...kept.map(k => (mine.get(k.id)?.state === 'sending' ? mine.get(k.id)! : k)), ...busy].sort(byWritten))
    void flush()
  }

  function enqueue(input: Omit<OutboxItem, 'state' | 'attempts' | 'error'>): OutboxItem {
    const item: OutboxItem = { ...input, state: 'queued', attempts: 0, error: null }
    set([...items, item])
    save(item)
    void flush()
    return item
  }

  function retry(id: string) {
    const item = find(id)
    if (!item || item.state !== 'failed') return
    patch(id, { state: 'queued', attempts: 0, error: null })
    void flush()
  }

  function discard(id: string) {
    const item = find(id)
    // One on its way cannot be called back.
    if (!item || item.state === 'sending') return
    drop(id)
  }

  function planRetry() {
    if (retryPlanned) return
    retryPlanned = true
    schedule(() => { retryPlanned = false; void flush() }, backoff(failures))
  }

  async function flush(): Promise<void> {
    if (flushing) { again = true; return }
    flushing = true
    try {
      do {
        again = false
        for (;;) {
          const next = items.find(i => i.state === 'queued')
          if (!next) break
          if (!(await deps.isOnline())) break
          if (!find(next.id)) continue // deleted while the question was asked
          patch(next.id, { state: 'sending' })
          let outcome: SendOutcome<M>
          try {
            outcome = await deps.send(find(next.id) ?? next, change => patch(next.id, change))
          } catch (error) {
            if (deps.isTransportError(error)) {
              // Never arrived: it keeps its place and its clock, and is tried again.
              patch(next.id, { state: 'queued', attempts: (find(next.id)?.attempts ?? next.attempts) + 1 })
              failures++
              planRetry()
              return
            }
            outcome = { ok: false, error: error instanceof Error && error.message ? error.message : NOT_SENT }
          }
          failures = 0
          const item = find(next.id) ?? next
          if (outcome.ok) {
            // The saved message is handed over first, so the screen never shows a moment without the bubble.
            try { deps.onSent?.(item, outcome.message) } catch { /* the caller's own problem */ }
            drop(next.id)
          } else if ('gone' in outcome) {
            if (find(next.id)) set(items.filter(i => i.id !== next.id))
          } else {
            patch(next.id, { state: 'failed', error: outcome.error || NOT_SENT })
            try { deps.onFailed?.(find(next.id) ?? item) } catch { /* the caller's own problem */ }
          }
        }
      } while (again)
    } finally {
      flushing = false
    }
  }

  return {
    load, sync, enqueue, retry, discard, flush,
    items: () => items,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    reset: () => { failures = 0; set([]) },
  }
}
