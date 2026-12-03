import 'server-only'

/**
 * Design previews — where the files are kept.
 *
 * Two stores, neither with a public address:
 *   · Supabase storage, the private "design-previews" bucket. The uploaded zip
 *     always waits here (a signed upload) until it is unpacked, then it is
 *     removed. Versions made before R2 was set up are here too.
 *   · Cloudflare R2, under design-previews/, for a version's unpacked files
 *     once R2 is set up. It has the room Supabase's free plan does not.
 *
 * Which store holds a version is written on its row (rules.ts, SiteLocation).
 * Either way the files come out only through /preview/<token>/site/…, which
 * adds the sandbox headers: no browser is ever given an address in a store.
 */
import type JSZip from 'jszip'
import { r2Delete, r2Get, r2ObjectSize, r2Put } from '@/lib/r2/objects'
import { MAX_UNPACKED_BYTES, PREVIEW_BUCKET, contentTypeFor, type SiteLocation } from './rules'
import { entryOf, inflateEntry, type PlannedFile } from './zip'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

/** Make the bucket if it is not there. Private, always. */
export async function ensurePreviewBucket(admin: Admin): Promise<void> {
  try { await admin.storage.createBucket(PREVIEW_BUCKET, { public: false }) } catch { /* Already there. */ }
}

/** Every file under a prefix, however deep. A folder is an entry with no id. */
async function listAll(admin: Admin, prefix: string, depth = 0): Promise<string[]> {
  if (depth > 12) return []
  const out: string[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.storage.from(PREVIEW_BUCKET).list(prefix, { limit: 1000, offset })
    if (error || !data?.length) break
    for (const item of data as { name: string; id: string | null }[]) {
      const path = `${prefix}/${item.name}`
      if (item.id === null) out.push(...await listAll(admin, path, depth + 1))
      else out.push(path)
    }
    if (data.length < 1000) break
  }
  return out
}

/** Delete everything under a prefix of the Supabase bucket. Best effort: a failure here is never worth failing the request for. */
export async function removePrefix(admin: Admin, prefix: string): Promise<void> {
  try {
    const paths = await listAll(admin, prefix)
    for (let i = 0; i < paths.length; i += 100) {
      await admin.storage.from(PREVIEW_BUCKET).remove(paths.slice(i, i + 100))
    }
  } catch { /* Left behind; nothing serves it. */ }
}

const AT_ONCE = 6

/** Run `job` over every item, a few at a time. */
async function each<T>(items: readonly T[], job: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) await job(item)
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker))
}

/**
 * Empty a version's folder: before files go into it, and after an attempt
 * that failed. Supabase is listed and cleared. R2 cannot be listed from here,
 * so the files named are removed; its folders are never reused, so there is
 * nothing else in one. Best effort, like removePrefix.
 */
export async function clearSite(admin: Admin, at: SiteLocation, files: readonly PlannedFile[]): Promise<void> {
  if (at.store === 'supabase') return removePrefix(admin, at.prefix)
  await each(files, async file => { await r2Delete(`${at.prefix}/${file.path}`) })
}

export type StoredSite =
  | { ok: true; totalBytes: number }
  /** `storeFailed`: the store would not take a file, as opposed to the zip being at fault. */
  | { ok: false; error: string; storeFailed: boolean }

/**
 * Unpack the planned files and store each in the version's folder. Stops at
 * the first failure; the caller removes whatever was stored.
 */
export async function storeSite(admin: Admin, zip: JSZip, files: readonly PlannedFile[], at: SiteLocation): Promise<StoredSite> {
  // Held in one object: the workers all write to it.
  const run: { totalBytes: number; failure: string | null; storeFailed: boolean } = { totalBytes: 0, failure: null, storeFailed: false }
  await each(files, async file => {
    if (run.failure) return
    try {
      const entry = entryOf(zip, file.entry)
      if (!entry) { run.failure = `"${file.path}" could not be read from the zip.`; return }
      const bytes = await inflateEntry(entry, file.size)
      run.totalBytes += bytes.byteLength
      if (run.totalBytes > MAX_UNPACKED_BYTES) { run.failure = 'Unpacked, the design is larger than the zip says. Zip it again and retry.'; return }
      const key = `${at.prefix}/${file.path}`
      const type = contentTypeFor(file.path) ?? 'application/octet-stream'
      let problem: string | null = null
      if (at.store === 'r2') {
        if (!(await r2Put(key, bytes, type))) problem = 'the file store did not accept it'
      } else {
        const { error } = await admin.storage.from(PREVIEW_BUCKET).upload(key, bytes, { contentType: type, upsert: true })
        if (error) problem = error.message
      }
      if (problem && !run.failure) { run.failure = `"${file.path}" could not be stored (${problem}).`; run.storeFailed = true }
    } catch (e) {
      if (run.failure) return
      run.failure = e instanceof Error && e.message.startsWith('"') ? e.message : `"${file.path}" could not be unpacked. The zip may be damaged.`
    }
  })
  return run.failure ? { ok: false, error: run.failure, storeFailed: run.storeFailed } : { ok: true, totalBytes: run.totalBytes }
}

// ── Reading a stored file for the public route ───────────────────────────────

export interface StoredFile {
  /** 200, or 206 / 416 when a byte range was asked for. */
  status: number
  body: ReadableStream<Uint8Array> | Blob | null
  contentLength: string | null
  contentRange: string | null
}

/**
 * One stored file, or null when it is not there. With a `range` (video and
 * audio seek this way, and Safari will not play a video without it) the bytes
 * are passed straight through from storage, so a seek does not pull the whole
 * file into memory.
 */
export async function openSiteFile(admin: Admin, at: SiteLocation, path: string, range?: string | null): Promise<StoredFile | null> {
  const key = `${at.prefix}/${path}`
  if (at.store === 'r2') return passedThrough(await r2Get(key, range))
  const bucket = admin.storage.from(PREVIEW_BUCKET)
  if (range) {
    const { data: signed, error } = await bucket.createSignedUrl(key, 60)
    if (error || !signed?.signedUrl) return null
    return passedThrough(await fetch(signed.signedUrl, { headers: { Range: range }, cache: 'no-store' }))
  }
  const { data, error } = await bucket.download(key)
  if (error || !data) return null
  return { status: 200, body: data as Blob, contentLength: String((data as Blob).size), contentRange: null }
}

/** A store's own answer, as the route will send it on. Anything but the file (or a refused range) is "not there". */
function passedThrough(res: Response | null): StoredFile | null {
  if (!res) return null
  if (res.status !== 200 && res.status !== 206 && res.status !== 416) {
    void res.body?.cancel().catch(() => undefined)
    return null
  }
  return {
    status: res.status, body: res.status === 416 ? null : res.body,
    contentLength: res.headers.get('content-length'), contentRange: res.headers.get('content-range'),
  }
}

/** Is there a file at this path? Used to tell a folder with an index.html from a wrong address. */
export async function siteFileExists(admin: Admin, at: SiteLocation, path: string): Promise<boolean> {
  const key = `${at.prefix}/${path}`
  if (at.store === 'r2') return (await r2ObjectSize(key)) !== null
  const cut = key.lastIndexOf('/')
  const { data, error } = await admin.storage.from(PREVIEW_BUCKET).list(key.slice(0, cut), { limit: 5, search: key.slice(cut + 1) })
  return !error && ((data ?? []) as { name: string; id: string | null }[]).some(f => f.name === key.slice(cut + 1) && f.id !== null)
}
