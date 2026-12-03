/**
 * Make a photo small before it leaves the device.
 *
 * A phone photo is several megabytes; a round picture beside a chat message is
 * shown at 32 to 96 pixels. The photo is cropped to its centre square, drawn at
 * 320 pixels and saved as WebP — about 15 to 30 KB — and only that is uploaded.
 * Browser only.
 */

export const AVATAR_SIZE = 320
const QUALITY = 0.82

/** A picture decoded and the right way up, however the browser manages it. */
export async function decodeImage(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    // Turns a phone photo the right way up from its orientation tag.
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    // Safari refuses some files in createImageBitmap but decodes them as an <img>.
    const url = URL.createObjectURL(file)
    try {
      const img = new Image()
      img.decoding = 'async'
      img.src = url
      await img.decode()
      return img
    } finally {
      URL.revokeObjectURL(url)
    }
  }
}

/** The centre square of a picture: where to start, and how wide. */
export function centreSquare(width: number, height: number): { x: number; y: number; side: number } {
  const side = Math.min(width, height)
  return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), side }
}

export async function compressAvatar(file: Blob): Promise<Blob> {
  let source: ImageBitmap | HTMLImageElement
  try { source = await decodeImage(file) } catch { throw new Error('This file could not be read as a photo. Try a JPG or PNG.') }
  const width = 'naturalWidth' in source ? source.naturalWidth : source.width
  const height = 'naturalHeight' in source ? source.naturalHeight : source.height
  if (!width || !height) throw new Error('This file could not be read as a photo. Try a JPG or PNG.')
  const { x, y, side } = centreSquare(width, height)
  const out = Math.min(AVATAR_SIZE, side)

  const canvas = document.createElement('canvas')
  canvas.width = out
  canvas.height = out
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot process photos.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, x, y, side, side, 0, 0, out, out)
  if ('close' in source) source.close()

  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', QUALITY))
  if (!blob) throw new Error('This browser cannot save the photo.')
  return blob
}
