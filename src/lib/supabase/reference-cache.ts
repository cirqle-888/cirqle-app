/**
 * One shared, short-lived copy of the app's reference data (see
 * ./reference-rules.ts for which reads qualify).
 *
 * HOW: the service-role client's `fetch` is wrapped. A qualifying GET is
 * remembered under the exact request it answers (URL, Accept, Prefer, Range):
 * first in this server instance's memory, behind that in Next's data cache,
 * which every instance shares. Every write the server sends to one of those
 * tables empties what was remembered BEFORE the write returns to its caller,
 * on every instance, so a page that saves and then re-reads always sees its
 * own change. No call site changes, and no call site can forget.
 *
 * "On every instance" works through one shared value, the VERSION: a write
 * replaces it, and something held in memory is used only while the version it
 * was read under is still the current one. Checking it costs one data-cache
 * read per request and no request to Supabase.
 *
 * WHAT IS NEVER CACHED: anything read with a signed-in person's own session
 * (only the service-role client is wrapped for reading), the signed-in
 * person's own employee row, private employee columns, chat, tasks, clients,
 * money — everything that is not in REFERENCE_TTL.
 *
 * Switch off without a deploy of new code: SUPABASE_REFERENCE_CACHE=off.
 */
import { revalidateTag, unstable_cache } from 'next/cache'
import { after } from 'next/server'
import { countRequest } from './request-counter'
import { REFERENCE_TTL, isCacheableRead, restTableOf, writtenReferenceTable } from './reference-rules'

type FetchLike = typeof fetch

export const referenceTag = (table: string) => `sb-ref:${table}`
/** On every cached read that embeds another table: any reference write empties these. */
export const EMBED_TAG = 'sb-ref:~embeds'
/** On the version: replaced by every write to any reference table. */
export const VERSION_TAG = 'sb-ref:~version'

/** Vercel's data cache refuses items over 2 MB; stay well under. */
const MAX_BODY_CHARS = 1_000_000
const KEPT_HEADERS = ['content-type', 'content-range', 'content-profile', 'preference-applied', 'content-location']

type Snapshot = { status: number; statusText: string; headers: [string, string][]; body: string }

class NotStored extends Error {
  constructor(readonly snapshot: Snapshot) { super('not stored') }
}

export const referenceCacheOn = (env: Record<string, string | undefined> = process.env) =>
  env.SUPABASE_REFERENCE_CACHE !== 'off'

// Writes whose revalidateTag could not run (a write made while a page was
// rendering, or outside a request). This process then skips the cache for
// that table until every entry written before the change has expired.
const dirtyUntil = new Map<string, number>()
const isDirty = (key: string, now: number) => (dirtyUntil.get(key) ?? 0) > now

// ── This instance's memory ──────────────────────────────────────────────────
type Remembered = { snapshot: Snapshot; version: string; expires: number }
const memory = new Map<string, Remembered>()
const MEMORY_MAX = 600

function remember(key: string, entry: Remembered) {
  if (memory.size >= MEMORY_MAX) {
    const now = Date.now()
    for (const [k, v] of memory) if (v.expires <= now) memory.delete(k)
    if (memory.size >= MEMORY_MAX) memory.clear()
  }
  memory.set(key, entry)
}

// ── The version ─────────────────────────────────────────────────────────────
// Made on first use, not on import: importing this file must never fail.
let versionReader: (() => Promise<string>) | null = null
const readVersion = () => (versionReader ??= unstable_cache(
  async () => `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  ['sb-ref-version'], { revalidate: false, tags: [VERSION_TAG] }))()

/** How long an ordinary read may go on trusting the version it last saw. */
const VERSION_MEMO_MS = 250
let versionMemo: { value: string; at: number } | null = null

/**
 * The current version, or null when it cannot be told (then nothing
 * remembered is used). `exact` always asks the shared cache — the permission
 * check does; an ordinary read reuses an answer up to a quarter of a second
 * old, which that exact read has usually just refreshed.
 */
export async function referenceVersion(exact = false): Promise<string | null> {
  if (!referenceCacheOn()) return null
  const now = Date.now()
  if (isDirty(VERSION_TAG, now)) return null
  if (!exact && versionMemo && now - versionMemo.at < VERSION_MEMO_MS) return versionMemo.value
  try {
    const value = await readVersion()
    versionMemo = { value, at: Date.now() }
    return value
  } catch { return null }
}

/**
 * Empty everything cached for one reference table. Called by the wrapped
 * clients on every write; call it by hand only for a write made some other
 * way (an RPC, a script).
 */
export function invalidateReference(table: string): void {
  const tags = [referenceTag(table), EMBED_TAG, VERSION_TAG]
  memory.clear()
  versionMemo = null
  try {
    // expire: 0 — the next read waits for fresh data; stale rows are never
    // served after a write (the default would serve them once more).
    for (const tag of tags) revalidateTag(tag, { expire: 0 })
  } catch {
    const until = Date.now() + 2 * 1000 * Math.max(...Object.values(REFERENCE_TTL))
    dirtyUntil.set(table, until)
    dirtyUntil.set(EMBED_TAG, until)
    dirtyUntil.set(VERSION_TAG, until)
  }
}

/**
 * Like invalidateReference, but the shared part waits until the answer has
 * gone back to the browser.
 *
 * WHY: in a Server Action, `revalidateTag(tag, { expire: 0 })` also tells Next
 * that the page changed, so Next RE-RENDERS THE WHOLE PAGE the person is on
 * and sends it back inside the action's answer — the action only finishes
 * after that render. On Tasks that is every task (seconds). An action whose
 * screen already shows its own change (the quick-create modals) does not
 * need that render.
 *
 * This instance stops using its cache for the table at once (memory emptied,
 * table marked dirty), so nothing here can read the old rows. Other instances
 * see the change a moment later, when `after()` runs, instead of at the end of
 * the action. Outside a request `after` is not available: invalidate now.
 */
export function invalidateReferenceAfterResponse(table: string): void {
  try {
    after(() => invalidateReference(table))
  } catch {
    invalidateReference(table)
    return
  }
  memory.clear()
  versionMemo = null
  const until = Date.now() + DEFERRED_DIRTY_MS
  for (const key of [table, EMBED_TAG, VERSION_TAG]) {
    if ((dirtyUntil.get(key) ?? 0) < until) dirtyUntil.set(key, until)
  }
}

/** How long this instance skips the cache for a table whose shared
 *  invalidation was deferred: comfortably longer than `after()` takes to run. */
const DEFERRED_DIRTY_MS = 10_000

const headerOf = (headers: HeadersInit | undefined, name: string): string => {
  if (!headers) return ''
  if (headers instanceof Headers) return headers.get(name) ?? ''
  if (Array.isArray(headers)) return headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? ''
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name)
  return hit ? String(hit[1]) : ''
}

const urlOf = (input: Parameters<FetchLike>[0]) =>
  typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
const methodOf = (input: Parameters<FetchLike>[0], init?: RequestInit) =>
  (init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET')).toUpperCase()

function toResponse(method: string, s: Snapshot): Response {
  const empty = method === 'HEAD' || s.status === 204 || s.status === 304
  return new Response(empty ? null : s.body, { status: s.status, statusText: s.statusText, headers: s.headers })
}

async function cachedRead(base: FetchLike, method: string, url: string, init: RequestInit | undefined): Promise<Response> {
  const table = restTableOf(url)!
  const ttl = REFERENCE_TTL[table]
  const now = Date.now()
  const embeds = (new URL(url).searchParams.get('select') ?? '').includes('(')
  const version = await referenceVersion()
  if (version === null || isDirty(table, now) || (embeds && isDirty(EMBED_TAG, now))) {
    countRequest(method, url)
    return base(url, init)
  }
  const window = Math.floor(now / (ttl * 1000))
  const keyParts = [
    method, url,
    headerOf(init?.headers, 'accept'), headerOf(init?.headers, 'prefer'),
    headerOf(init?.headers, 'range'), headerOf(init?.headers, 'accept-profile'),
  ]
  const memoryKey = keyParts.join('\n')
  const held = memory.get(memoryKey)
  if (held && held.version === version && held.expires > now) {
    countRequest(method, url, true)
    return toResponse(method, held.snapshot)
  }

  let sent = false
  const load = unstable_cache(
    async (): Promise<Snapshot> => {
      sent = true
      countRequest(method, url)
      // No abort signal: the answer is for every caller of this key, not only
      // the one whose page happened to ask first.
      const res = await base(url, { method, headers: init?.headers })
      const snapshot: Snapshot = {
        status: res.status,
        statusText: res.statusText,
        headers: KEPT_HEADERS.flatMap(h => { const v = res.headers.get(h); return v == null ? [] : [[h, v] as [string, string]] }),
        body: method === 'HEAD' ? '' : await res.text(),
      }
      // An error or an oversized answer is handed back to this caller and
      // stored for nobody: a failed read must never become "the list is empty"
      // for the next minute.
      if (!res.ok || snapshot.body.length > MAX_BODY_CHARS) throw new NotStored(snapshot)
      return snapshot
    },
    [
      'sb-ref-v1', ...keyParts,
      // A hard time limit. Next would otherwise hand out an expired answer
      // once more while it refreshes in the background; with the time window
      // in the key an entry is simply never found after its window closes.
      String(window),
    ],
    { revalidate: ttl * 2, tags: embeds ? [referenceTag(table), EMBED_TAG] : [referenceTag(table)] },
  )

  try {
    const snapshot = await load()
    if (!sent) countRequest(method, url, true)
    // Held only to the end of the same time window, and only under the
    // version read BEFORE the request went out: a write that landed meanwhile
    // has already replaced the version, so this copy is never used.
    remember(memoryKey, { snapshot, version, expires: (window + 1) * ttl * 1000 })
    return toResponse(method, snapshot)
  } catch (e) {
    if (e instanceof NotStored) return toResponse(method, e.snapshot)
    // The request itself failed: the caller gets that failure, as always.
    if (sent) throw e
    // The cache is not available here (a script, a unit test): read directly.
    countRequest(method, url)
    return base(url, init)
  }
}

/**
 * The fetch for a server-side Supabase client.
 *
 *  - `cacheReads: true` (service-role client only): qualifying reference reads
 *    are answered from the shared cache.
 *  - always: a write to a reference table empties that table's cache before
 *    the write's own answer is returned.
 *  - `invalidateAfterResponse: true`: the shared part of that waits until the
 *    Server Action has answered (see invalidateReferenceAfterResponse).
 */
export function referenceFetch(
  opts: { cacheReads: boolean; invalidateAfterResponse?: boolean },
  base: FetchLike = fetch,
): FetchLike {
  return async (input, init) => {
    const url = urlOf(input)
    const method = methodOf(input, init)
    if (!referenceCacheOn()) { countRequest(method, url); return base(input, init) }

    if (opts.cacheReads && typeof input === 'string' && isCacheableRead(method, url)) {
      return cachedRead(base, method, url, init)
    }
    countRequest(method, url)
    const written = writtenReferenceTable(method, url)
    if (!written) return base(input, init)
    try {
      return await base(input, init)
    } finally {
      // Also after a failure: a write that timed out may still have landed.
      if (opts.invalidateAfterResponse) invalidateReferenceAfterResponse(written)
      else invalidateReference(written)
    }
  }
}

/**
 * For the permission check: a value that changes — on every server instance —
 * whenever an employee, a designation, a designation's permissions (or any
 * other reference table) is written. Something remembered about what a person
 * may do is good only while this still reads the same. `null` = could not
 * tell: trust nothing remembered.
 */
export async function permissionEpoch(): Promise<string | null> {
  // Switched off: behave exactly as before this file existed (a plain 30 s memory).
  if (!referenceCacheOn()) return 'off'
  return referenceVersion(true)
}

/** Tests only. */
export function resetReferenceMemory(): void {
  memory.clear()
  dirtyUntil.clear()
  versionMemo = null
}
