/**
 * Small copies of chat pictures, for the bubble.
 *
 * A sent picture is kept at up to 1600 pixels (lib/chat/shrink-image), which
 * the full-screen viewer needs, but a bubble is at most 288 pixels tall. So
 * each picture also gets a small WebP kept beside it, about a fifth of the
 * bytes, and the bubble loads that one. It is made on the server, once:
 * straight after the picture is sent, and for older pictures the first time
 * a chat that shows them is opened. Until it exists the bubble shows the
 * picture itself, as before. Nothing about the picture or its row changes.
 */

import 'server-only'
import { after } from 'next/server'
import { isR2Path } from '@/lib/chat/attachment-store'

const BUCKET = 'chat-attachments'
/** Long edge of the small copy: sharp on a phone screen at bubble size. */
export const THUMB_EDGE = 640
/** Below this a picture is already small enough to load quickly as it is. */
export const THUMB_FROM_BYTES = 80 * 1024
/** At most this many older pictures are given a small copy per chat opened. */
const BACKFILL_PER_REQUEST = 6

/** Where the small copy of a stored picture is kept. */
export function thumbPathFor(storagePath: string): string {
  return `${storagePath}.thumb.webp`
}

/** Whether a picture gets a small copy: a still picture in Supabase storage, big enough to be worth it. */
export function wantsThumb(row: { storage_path: string; mime_type: string | null; size_bytes: number | null }): boolean {
  const type = (row.mime_type ?? '').toLowerCase()
  if (!type.startsWith('image/') || type === 'image/gif' || type === 'image/svg+xml') return false
  if (isR2Path(row.storage_path)) return false
  return (row.size_bytes ?? 0) >= THUMB_FROM_BYTES
}

let sharpBroken = false
const inFlight = new Set<string>()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function makeThumb(admin: any, storagePath: string): Promise<void> {
  if (sharpBroken || inFlight.has(storagePath)) return
  inFlight.add(storagePath)
  try {
    let sharp: typeof import('sharp').default
    try { sharp = (await import('sharp')).default } catch { sharpBroken = true; return }
    const { data, error } = await admin.storage.from(BUCKET).download(storagePath)
    if (error || !data) return
    const input = Buffer.from(await (data as Blob).arrayBuffer())
    const small = await sharp(input, { failOn: 'none' })
      .rotate()
      .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer()
    // Never larger than what it stands in for.
    if (small.length >= input.length) return
    await admin.storage.from(BUCKET).upload(thumbPathFor(storagePath), small, {
      contentType: 'image/webp',
      cacheControl: '31536000',
      upsert: false,
    })
  } catch {
    // A picture sharp cannot read keeps showing in full.
  } finally {
    inFlight.delete(storagePath)
  }
}

/**
 * Make small copies after the response has gone, so nobody waits for them.
 * Best effort: a failure only means the bubble keeps loading the full picture.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function makeThumbsLater(admin: any, storagePaths: string[], limit = BACKFILL_PER_REQUEST): void {
  const todo = [...new Set(storagePaths)].filter(p => !inFlight.has(p)).slice(0, limit)
  if (!todo.length || sharpBroken) return
  try {
    after(async () => {
      for (const p of todo) await makeThumb(admin, p)
    })
  } catch {
    // Outside a request (a script, a test): nothing to schedule on.
  }
}
