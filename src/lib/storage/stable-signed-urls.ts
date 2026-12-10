/**
 * One signed link per stored file, reused until it is half-way to expiring.
 *
 * WHY: a private file's link used to be signed afresh on every load of a
 * chat, so the same picture had a different address each time and the browser
 * could never reuse its copy — one voice note was downloaded 30 times in a
 * day. With the same link handed out again, the browser's own cache answers
 * and nothing leaves Supabase. It also saves the signing request itself.
 *
 * A link is signed for 24 hours and handed out for the 12-hour window it was
 * made in, so whoever receives it always has at least 12 hours of use — the
 * lifetime these links had before. The bucket stays private, and a link is
 * still only ever given to someone the caller has already checked may see
 * the file: this module decides nothing about access.
 *
 * Remembered in this server instance's memory, and behind that in Next's data
 * cache (shared between instances). Files that are not remembered are signed
 * together in one request, as before.
 */
import { unstable_cache } from 'next/cache'

export const SIGNED_FOR_SECONDS = 24 * 3600
export const REUSED_FOR_SECONDS = 12 * 3600

type SignedRow = { path: string | null; signedUrl: string | null; error?: string | null }
/** The part of supabase-js storage this needs (`admin.storage.from(bucket)`). */
export interface SigningBucket {
  createSignedUrls(paths: string[], expiresIn: number): Promise<{ data: SignedRow[] | null; error: unknown }>
}

const memory = new Map<string, { url: string; window: number }>()
const MEMORY_MAX = 5000

// Files asked for at the same moment are signed in one request.
type Waiting = { path: string; resolve: (url: string) => void; reject: (e: Error) => void }
const queues = new Map<string, { bucket: SigningBucket; waiting: Waiting[] }>()

function signTogether(bucketName: string, bucket: SigningBucket, path: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let q = queues.get(bucketName)
    if (!q) {
      q = { bucket, waiting: [] }
      queues.set(bucketName, q)
      setTimeout(() => {
        const batch = queues.get(bucketName)!
        queues.delete(bucketName)
        void flush(batch.bucket, batch.waiting)
      }, 5)
    }
    q.waiting.push({ path, resolve, reject })
  })
}

async function flush(bucket: SigningBucket, waiting: Waiting[]) {
  try {
    const paths = [...new Set(waiting.map(w => w.path))]
    const { data } = await bucket.createSignedUrls(paths, SIGNED_FOR_SECONDS)
    const byPath = new Map<string, string>()
    for (const row of data ?? []) if (row.path && row.signedUrl && !row.error) byPath.set(row.path, row.signedUrl)
    for (const w of waiting) {
      const url = byPath.get(w.path)
      if (url) w.resolve(url)
      else w.reject(new Error('not signed'))   // thrown → remembered by nobody
    }
  } catch (e) {
    for (const w of waiting) w.reject(e instanceof Error ? e : new Error(String(e)))
  }
}

/**
 * Links that SHOW the given files (not "save as" links — those are rare and
 * are signed on the spot by the caller). A file that could not be signed is
 * simply absent from the answer, as with createSignedUrls.
 */
export async function stableSignedUrls(
  bucketName: string,
  bucket: SigningBucket,
  paths: readonly string[],
  now: number = Date.now(),
): Promise<Map<string, string>> {
  const window = Math.floor(now / (REUSED_FOR_SECONDS * 1000))
  const out = new Map<string, string>()
  await Promise.all([...new Set(paths)].filter(Boolean).map(async path => {
    const key = `${bucketName}/${path}`
    const held = memory.get(key)
    if (held && held.window === window) { out.set(path, held.url); return }
    let url: string | null = null
    try {
      url = await unstable_cache(
        () => signTogether(bucketName, bucket, path),
        ['stable-signed-url-v1', bucketName, path, String(window)],
        { revalidate: REUSED_FOR_SECONDS },
      )()
    } catch {
      // No shared cache here (a script, a unit test), or signing failed: one
      // plain attempt, remembered only by this instance.
      url = await signTogether(bucketName, bucket, path).catch(() => null)
    }
    if (!url) return
    if (memory.size >= MEMORY_MAX) memory.clear()
    memory.set(key, { url, window })
    out.set(path, url)
  }))
  return out
}

/** Tests only. */
export function resetStableSignedUrls(): void { memory.clear(); queues.clear() }
