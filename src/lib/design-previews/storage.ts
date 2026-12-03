import 'server-only'

/**
 * Design previews — the private bucket.
 *
 * Nothing in the bucket has a public address. Files go in through a signed
 * upload (the zip) or the service role (the unpacked files), and come out only
 * through /preview/<token>/site/…, which adds the sandbox headers.
 */
import type JSZip from 'jszip'
import { MAX_UNPACKED_BYTES, PREVIEW_BUCKET, contentTypeFor } from './rules'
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

/** Delete everything under a prefix. Best effort: a failure here is never worth failing the request for. */
export async function removePrefix(admin: Admin, prefix: string): Promise<void> {
  try {
    const paths = await listAll(admin, prefix)
    for (let i = 0; i < paths.length; i += 100) {
      await admin.storage.from(PREVIEW_BUCKET).remove(paths.slice(i, i + 100))
    }
  } catch { /* Left behind; nothing serves it. */ }
}

const UPLOADS_AT_ONCE = 6

/**
 * Unpack the planned files and store each under `prefix`. Stops at the first
 * failure; the caller removes whatever was stored.
 */
export async function storeSite(
  admin: Admin, zip: JSZip, files: readonly PlannedFile[], prefix: string,
): Promise<{ ok: true; totalBytes: number } | { ok: false; error: string }> {
  // Held in one object: the workers below all write to it.
  const run: { totalBytes: number; failure: string | null; next: number } = { totalBytes: 0, failure: null, next: 0 }
  const worker = async () => {
    while (!run.failure) {
      const file = files[run.next++]
      if (!file) return
      try {
        const entry = entryOf(zip, file.entry)
        if (!entry) { run.failure = `"${file.path}" could not be read from the zip.`; return }
        const bytes = await inflateEntry(entry, file.size)
        run.totalBytes += bytes.byteLength
        if (run.totalBytes > MAX_UNPACKED_BYTES) { run.failure = 'Unpacked, the design is larger than the zip says. Zip it again and retry.'; return }
        const { error } = await admin.storage.from(PREVIEW_BUCKET).upload(`${prefix}/${file.path}`, bytes, {
          contentType: contentTypeFor(file.path) ?? 'application/octet-stream', upsert: true,
        })
        if (error) { run.failure = `"${file.path}" could not be stored (${error.message}).`; return }
      } catch (e) {
        run.failure = e instanceof Error && e.message.startsWith('"') ? e.message : `"${file.path}" could not be unpacked. The zip may be damaged.`
        return
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(UPLOADS_AT_ONCE, files.length) }, worker))
  return run.failure ? { ok: false, error: run.failure } : { ok: true, totalBytes: run.totalBytes }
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
export async function openSiteFile(admin: Admin, key: string, range?: string | null): Promise<StoredFile | null> {
  const bucket = admin.storage.from(PREVIEW_BUCKET)
  if (range) {
    const { data: signed, error } = await bucket.createSignedUrl(key, 60)
    if (error || !signed?.signedUrl) return null
    const res = await fetch(signed.signedUrl, { headers: { Range: range }, cache: 'no-store' })
    if (res.status !== 200 && res.status !== 206 && res.status !== 416) return null
    return {
      status: res.status, body: res.status === 416 ? null : res.body,
      contentLength: res.headers.get('content-length'), contentRange: res.headers.get('content-range'),
    }
  }
  const { data, error } = await bucket.download(key)
  if (error || !data) return null
  return { status: 200, body: data as Blob, contentLength: String((data as Blob).size), contentRange: null }
}

/** Is there a file at this key? Used to tell a folder with an index.html from a wrong address. */
export async function siteFileExists(admin: Admin, key: string): Promise<boolean> {
  const at = key.lastIndexOf('/')
  const { data, error } = await admin.storage.from(PREVIEW_BUCKET).list(key.slice(0, at), { limit: 5, search: key.slice(at + 1) })
  return !error && ((data ?? []) as { name: string; id: string | null }[]).some(f => f.name === key.slice(at + 1) && f.id !== null)
}
