/**
 * Make a picture small before it is sent in chat, as messengers do.
 *
 * A phone screenshot is a 1 to 3 MB PNG; a photo is several MB. Shown in a
 * chat bubble and on a phone, neither needs more than about 1600 pixels on
 * its long edge, and WebP at good quality holds that in 100 to 300 KB — so
 * the send takes a moment instead of a while. Anything that is not a plain
 * still picture (GIF, SVG, a file already small) goes as it is. Browser only.
 */

import { decodeImage } from '@/lib/avatars/compress'

/** Long edge of a sent picture. */
export const CHAT_IMAGE_MAX_EDGE = 1600
/** Below this a picture is sent untouched: the saving is not worth the work. */
export const CHAT_IMAGE_SHRINK_FROM = 300 * 1024
const QUALITY = 0.82

const SHRINKABLE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif', 'image/bmp', 'image/tiff'])

export function isShrinkable(type: string, sizeBytes: number): boolean {
  return SHRINKABLE.has(type.toLowerCase()) && sizeBytes >= CHAT_IMAGE_SHRINK_FROM
}

/** The size a picture is drawn at: no larger than `max` on its long edge, never enlarged. */
export function fitWithin(width: number, height: number, max = CHAT_IMAGE_MAX_EDGE): { width: number; height: number } {
  const long = Math.max(width, height)
  if (long <= max) return { width, height }
  const scale = max / long
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** The file's name with the extension of the format it was saved in. */
export function shrunkName(name: string, type: string): string {
  const ext = type === 'image/webp' ? 'webp' : type === 'image/jpeg' ? 'jpg' : null
  if (!ext) return name
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, '') || 'image'
  return `${base}.${ext}`
}

export interface PreparedImage {
  /** What the bubble shows: the shrunk picture, or the file as given. */
  file: File
  /**
   * The untouched file, only when `file` is a shrunk copy of it. Sent too
   * when the person asks for full quality (Save HD, printing, clients).
   */
  original: File | null
  /** Pixel size of `file`, when the picture could be read. */
  width: number | null
  height: number | null
}

/**
 * The picture to send, shrunk when that helps, with its size and (when it
 * was shrunk) the original kept aside. Never throws — a picture the browser
 * cannot read is sent as it is.
 */
export async function prepareChatImage(file: File): Promise<PreparedImage> {
  const asIs: PreparedImage = { file, original: null, width: null, height: null }
  if (!file.type.startsWith('image/')) return asIs
  const shrink = isShrinkable(file.type, file.size)
  try {
    const source = await decodeImage(file)
    const width = 'naturalWidth' in source ? source.naturalWidth : source.width
    const height = 'naturalHeight' in source ? source.naturalHeight : source.height
    if (!width || !height) { if ('close' in source) source.close(); return asIs }
    if (!shrink) { if ('close' in source) source.close(); return { ...asIs, width, height } }
    const size = fitWithin(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) { if ('close' in source) source.close(); return { ...asIs, width, height } }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, size.width, size.height)
    if ('close' in source) source.close()

    // WebP where the browser can write it; JPEG where it cannot (older Safari
    // answers a WebP request with a PNG, which is no smaller).
    let blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', QUALITY))
    if (!blob || blob.type !== 'image/webp') {
      blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    }
    if (!blob || blob.size >= file.size) return { ...asIs, width, height }
    const small = new File([blob], shrunkName(file.name, blob.type), { type: blob.type, lastModified: file.lastModified })
    return { file: small, original: file, width: size.width, height: size.height }
  } catch {
    return asIs
  }
}

/** The picture to send: shrunk when that helps, otherwise the file as given. */
export async function shrinkImageForChat(file: File): Promise<File> {
  return (await prepareChatImage(file)).file
}
