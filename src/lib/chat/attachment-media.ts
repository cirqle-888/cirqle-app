'use client'

/**
 * Saving and sharing a chat attachment in the best quality there is.
 *
 * A picture in chat is shown shrunk; the untouched file is kept beside it
 * when the sender asked for full quality. Save and Share take that one when
 * it exists, otherwise the file as shown.
 *
 * On a phone the file never leaves the app:
 *   · it is fetched once, early (the picture viewer asks as soon as a picture
 *     is on screen), so Share opens at once. iPhone Safari also refuses a
 *     share sheet asked for after a slow download, which used to fall back to
 *     opening the bare file in a browser window;
 *   · a WebP picture (what the app stores) becomes a JPEG, or a PNG when it
 *     has see-through parts, so Photos and WhatsApp take it like any photo;
 *   · iPhone: Save opens the share sheet, whose "Save Image" puts it in
 *     Photos (a web page has no other way in); Android: it is downloaded to
 *     the phone, where the gallery shows it; the phone app: straight into
 *     the gallery's "Cirqle" album, as WhatsApp does (the share sheet on a
 *     copy of the app too old to do that).
 * On a computer Save is a download through a link that carries
 * `Content-Disposition: attachment`; the desktop app puts it on its shelf.
 */

import { getAttachmentUrl } from '@/app/(dashboard)/dashboard/chat/actions'
import { isNative } from '@/lib/native'
import { deliverFile, openInBrowser, saveToGallery } from '@/lib/native-files'

export interface MediaRef {
  id: string
  name: string
  mimeType?: string | null
  /** A link that saves the kept original, when there is one (ChatAttachment.originalUrl). */
  originalUrl?: string | null
  /** The address the file is shown from. Read when a fresh link cannot be had (no connection). */
  url?: string | null
}

/**
 * `gallery`: it is in the phone's gallery now.
 * `denied`: the phone did not let the app save (Android 9 and earlier ask once).
 * `retry`: the file was not ready in time for the share sheet; it is now, so a second tap works.
 */
export type ShareOutcome = 'shared' | 'saved' | 'gallery' | 'denied' | 'cancelled' | 'failed' | 'retry'

/** A link that saves the file (the original when it was kept). */
export async function saveLinkFor(ref: MediaRef): Promise<string> {
  if (ref.originalUrl) return ref.originalUrl
  const res = await getAttachmentUrl(ref.id, { variant: 'original', download: true })
  if (!res.ok) throw new Error(res.error)
  return res.data.url
}

// ── Pure helpers (tested) ──────────────────────────────────────────────────────

export type Device = 'iphone' | 'android' | 'computer'

/** Which kind of device a browser is on, from its user agent. */
export function deviceFrom(ua: string, maxTouchPoints = 0): Device {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'iphone'
  if (/Android/.test(ua)) return 'android'
  return 'computer'
}

/** The file name with its extension changed to match the picture it now holds. */
export function renameForType(name: string, mime: string): string {
  const ext = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : null
  if (!ext) return name
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, '') || 'picture'
  return `${base}.${ext}`
}

// ── Preparing the file ─────────────────────────────────────────────────────────

function device(): Device {
  if (typeof navigator === 'undefined') return 'computer'
  return deviceFrom(navigator.userAgent, navigator.maxTouchPoints ?? 0)
}

/** A WebP as a JPEG (or a PNG when it has see-through parts); the original blob when it cannot be drawn. */
async function toPhotoFormat(blob: Blob): Promise<Blob> {
  if (blob.type !== 'image/webp') return blob
  try {
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return blob
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let clear = false
    for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { clear = true; break }
    let type = 'image/png'
    if (!clear) {
      type = 'image/jpeg'
      // JPEG has no transparency: paint behind the picture so nothing turns black.
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    const out = await new Promise<Blob | null>(res => canvas.toBlob(res, type, 0.92))
    return out ?? blob
  } catch {
    return blob
  }
}

/**
 * The file's bytes: through a fresh link, or, when that cannot be had (no
 * connection), the copy the phone kept from showing the picture.
 */
async function readBytes(ref: MediaRef): Promise<Blob> {
  try {
    const url = await saveLinkFor(ref)
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) throw new Error(`Could not read the file (${res.status}).`)
    return await res.blob()
  } catch (e) {
    if (!ref.url) throw e
    try {
      const kept = await fetch(ref.url, { cache: 'force-cache' })
      if (!kept.ok) throw e
      return await kept.blob()
    } catch { throw e }
  }
}

async function buildFile(ref: MediaRef): Promise<File> {
  const raw = await readBytes(ref)
  const typed = raw.type ? raw : new Blob([raw], { type: ref.mimeType || 'application/octet-stream' })
  const blob = await toPhotoFormat(typed)
  return new File([blob], renameForType(ref.name, blob.type), { type: blob.type || 'application/octet-stream' })
}

const ready = new Map<string, File>()
const pending = new Map<string, Promise<File>>()
const MAX_KEPT = 6

function keyOf(ref: MediaRef): string {
  return `${ref.id}:${ref.originalUrl ? 'hd' : 'sd'}`
}

/**
 * Fetch (and convert) the file now, so Save and Share need no wait later.
 * Safe to call many times; a failure is forgotten so the next call tries again.
 */
export function prepareAttachment(ref: MediaRef): Promise<File> {
  const key = keyOf(ref)
  const done = ready.get(key)
  if (done) return Promise.resolve(done)
  let p = pending.get(key)
  if (!p) {
    p = buildFile(ref).then(file => {
      ready.set(key, file)
      // Keep only the last few, so a long scroll through pictures does not fill memory.
      while (ready.size > MAX_KEPT) ready.delete(ready.keys().next().value as string)
      return file
    }).finally(() => pending.delete(key))
    pending.set(key, p)
  }
  return p
}

function isCancel(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name ?? ''
  const msg = String((e as { message?: string } | null)?.message ?? '').toLowerCase()
  return name === 'AbortError' || msg.includes('cancel') || msg.includes('abort')
}

type ShareNav = Navigator & { canShare?: (d: ShareData) => boolean; share?: (d: ShareData) => Promise<void> }

/**
 * Open the share sheet with the file. When the file had to be downloaded
 * first, the browser may no longer count this as the user's tap and refuses:
 * that is `retry` (the file is ready now).
 */
async function shareFile(ref: MediaRef): Promise<ShareOutcome | null> {
  const nav = navigator as ShareNav
  if (!nav.share || !nav.canShare) return null
  const cached = ready.get(keyOf(ref))
  let file: File
  try { file = cached ?? await prepareAttachment(ref) } catch { return null }
  if (!nav.canShare({ files: [file] })) return null
  try {
    // Files only, no title: with text beside it iOS offers to save a note too.
    await nav.share({ files: [file] })
    return 'shared'
  } catch (e) {
    if ((e as { name?: string } | null)?.name === 'NotAllowedError' && !cached) return 'retry'
    if (isCancel(e)) return 'cancelled'
    return null
  }
}

/** Download the prepared file from memory: it stays in the app and keeps its photo format. */
async function downloadFile(ref: MediaRef): Promise<ShareOutcome> {
  const file = await prepareAttachment(ref)
  const href = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = href
  a.download = file.name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
  return 'saved'
}

/**
 * The phone app. Save puts a picture or video straight in the gallery; Share,
 * and Save on a copy of the app that cannot reach the gallery, open the share
 * sheet. The phone's browser only when the file cannot be read here.
 */
async function deliverNative(ref: MediaRef, outcome: 'saved' | 'shared'): Promise<ShareOutcome> {
  try {
    const file = await prepareAttachment(ref)
    if (outcome === 'saved') {
      let inGallery = false
      try { inGallery = await saveToGallery(file, file.name) }
      catch (e) {
        // The person said no to the permission: say so, do not open something else.
        if ((e as { code?: string } | null)?.code === 'DENIED') return 'denied'
        console.error('Could not save to the gallery', e)
      }
      if (inGallery) return 'gallery'
    }
    return (await deliverFile(file, file.name)) ? outcome : 'failed'
  }
  catch {
    openInBrowser(await saveLinkFor(ref))
    return 'saved'
  }
}

/** Save the file: to Photos (iPhone), the phone's downloads (Android), or a download on a computer. */
export async function saveAttachment(ref: MediaRef): Promise<ShareOutcome> {
  if (isNative()) return deliverNative(ref, 'saved')
  const kind = device()
  if (kind === 'iphone') {
    const shared = await shareFile(ref)
    if (shared) return shared === 'shared' ? 'saved' : shared
    return downloadFile(ref)
  }
  if (kind === 'android') return downloadFile(ref)
  const url = await saveLinkFor(ref)
  const a = document.createElement('a')
  a.href = url
  a.download = ref.name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  return 'saved'
}

/**
 * Share the file: the phone's share sheet, the browser's when it can take
 * files (Android Chrome, Safari), otherwise saved for sharing from the file.
 */
export async function shareAttachment(ref: MediaRef): Promise<ShareOutcome> {
  if (isNative()) return deliverNative(ref, 'shared')
  const shared = await shareFile(ref)
  if (shared) return shared
  return saveAttachment(ref)
}
