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

/**
 * The picture to send: shrunk when that helps, otherwise the file as given.
 * Never throws — a picture the browser cannot read is sent as it is.
 */
export async function shrinkImageForChat(file: File): Promise<File> {
  if (!isShrinkable(file.type, file.size)) return file
  try {
    const source = await decodeImage(file)
    const width = 'naturalWidth' in source ? source.naturalWidth : source.width
    const height = 'naturalHeight' in source ? source.naturalHeight : source.height
    if (!width || !height) return file
    const size = fitWithin(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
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
    if (!blob || blob.size >= file.size) return file
    return new File([blob], shrunkName(file.name, blob.type), { type: blob.type, lastModified: file.lastModified })
  } catch {
    return file
  }
}
