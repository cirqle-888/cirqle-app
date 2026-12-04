/**
 * What the app asks of R2.
 *
 * For a browser: a link to upload one file, a link to download it, and
 * whether a file really arrived (chat attachments).
 *
 * From the server itself: store, read and remove one object (design previews,
 * whose files are unpacked here and only ever served through the app).
 *
 * Server only. The keys stay here; a browser only ever sees a link that works
 * for one object and expires.
 */

import 'server-only'
import { r2Config } from './config'
import { readListingPage } from './listing'
import { presign } from './sign'

/** How long a download link lives. Matches the Supabase chat links beside it (ATTACHMENT_URL_SECONDS). */
const DOWNLOAD_SECONDS = 12 * 3600
/** How long someone has to finish an upload. A 200 MB file on a slow line needs room. */
const UPLOAD_SECONDS = 2 * 60 * 60

/**
 * `attachment; filename="…"`, written so a name with spaces, Malayalam or
 * quotes in it still arrives intact (RFC 5987/6266).
 */
export function contentDisposition(fileName: string, inline: boolean): string {
  const kind = inline ? 'inline' : 'attachment'
  const plain = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

/** A link the browser can PUT one file to. Null when R2 is not set up. */
export function r2UploadUrl(key: string): string | null {
  const config = r2Config()
  if (!config) return null
  return presign({ method: 'PUT', ...config, key, expiresIn: UPLOAD_SECONDS })
}

/**
 * A link to download or show one file. Null when R2 is not set up. A picture,
 * sound or video is shown in place unless `inline: false` asks for a link
 * that saves it under its name (Save HD, printing).
 */
export function r2DownloadUrl(key: string, options?: { fileName?: string; mimeType?: string | null; inline?: boolean }): string | null {
  const config = r2Config()
  if (!config) return null
  const mimeType = options?.mimeType ?? null
  const inline = options?.inline ?? (!!mimeType && (mimeType.startsWith('image/') || mimeType.startsWith('audio/') || mimeType.startsWith('video/')))
  const query: Record<string, string> = {}
  if (mimeType) query['response-content-type'] = mimeType
  if (options?.fileName) query['response-content-disposition'] = contentDisposition(options.fileName, inline)
  return presign({ method: 'GET', ...config, key, expiresIn: DOWNLOAD_SECONDS, query })
}

/**
 * The size R2 actually holds for this key, or null if there is nothing there.
 * Used to confirm an upload finished — and that what arrived is the size the
 * browser said it would be, since a signed upload link does not enforce one.
 */
export async function r2ObjectSize(key: string): Promise<number | null> {
  const config = r2Config()
  if (!config) return null
  const url = presign({ method: 'HEAD', ...config, key, expiresIn: 60 })
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store' })
    if (!res.ok) return null
    const length = Number(res.headers.get('content-length'))
    return Number.isFinite(length) ? length : null
  } catch {
    return null
  }
}

// ── From the server itself ───────────────────────────────────────────────────

/** A link the server makes for itself is used at once. */
const SERVER_LINK_SECONDS = 300
/** How long R2 has to answer one of the server's own requests. */
const SERVER_TIMEOUT_MS = 30_000

/**
 * Store one object. False when R2 is not set up, could not be reached, or
 * would not take it. Storing to a key that is already there replaces it.
 */
export async function r2Put(key: string, body: Uint8Array, contentType: string): Promise<boolean> {
  const config = r2Config()
  if (!config) return false
  const url = presign({ method: 'PUT', ...config, key, expiresIn: SERVER_LINK_SECONDS })
  try {
    const res = await fetch(url, {
      method: 'PUT', body: body as BodyInit, headers: { 'content-type': contentType },
      cache: 'no-store', signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Read one object, whole or the byte range asked for. R2's answer is handed
 * back as it came (200, 206, 404, 416 …) with its body unread, so a large file
 * can be passed straight on without being held in memory. Null when R2 is not
 * set up or could not be reached.
 */
export async function r2Get(key: string, range?: string | null): Promise<Response | null> {
  const config = r2Config()
  if (!config) return null
  const url = presign({ method: 'GET', ...config, key, expiresIn: SERVER_LINK_SECONDS })
  // The clock covers the wait for R2's answer, not the reading of the body: a
  // video passed on to a slow phone may take longer than any fixed limit.
  const waiting = new AbortController()
  const timer = setTimeout(() => waiting.abort(), SERVER_TIMEOUT_MS)
  try {
    return await fetch(url, { headers: range ? { Range: range } : undefined, cache: 'no-store', signal: waiting.signal })
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Remove one object. Removing what is not there counts as done, as it does for R2. */
export async function r2Delete(key: string): Promise<boolean> {
  const config = r2Config()
  if (!config) return false
  const url = presign({ method: 'DELETE', ...config, key, expiresIn: SERVER_LINK_SECONDS })
  try {
    const res = await fetch(url, { method: 'DELETE', cache: 'no-store', signal: AbortSignal.timeout(SERVER_TIMEOUT_MS) })
    return res.ok || res.status === 404
  } catch {
    return false
  }
}

/**
 * How much the R2 bucket holds. R2 keeps no running total, so this walks the
 * listing a thousand objects at a time. `complete` is false when there was
 * more than this was willing to read — the figures are then a floor, not a
 * total, and the page says so rather than quietly understating.
 */
export async function r2BucketUsage(maxPages = 20): Promise<{ objects: number; bytes: number; complete: boolean } | null> {
  const config = r2Config()
  if (!config) return null
  let objects = 0
  let bytes = 0
  let token: string | null = null
  for (let page = 0; page < maxPages; page++) {
    const query: Record<string, string> = { 'list-type': '2', 'max-keys': '1000' }
    if (token) query['continuation-token'] = token
    const url = presign({ method: 'GET', ...config, key: '', expiresIn: 60, query })
    let xml: string
    try {
      const res = await fetch(url, { cache: 'no-store' })
      if (!res.ok) return null
      xml = await res.text()
    } catch {
      return null
    }
    const read = readListingPage(xml)
    objects += read.objects
    bytes += read.bytes
    token = read.next
    if (!token) return { objects, bytes, complete: true }
  }
  return { objects, bytes, complete: false }
}
