/**
 * The copy of an approved picture that goes to Instagram and Facebook.
 *
 * Chat keeps a picture as WebP (lib/chat/shrink-image) and may keep the
 * untouched original beside it, of whatever type it was. Instagram's
 * publishing API takes JPEG only (8 MB, sRGB) and Facebook Page photos take
 * JPEG, BMP, PNG, GIF or TIFF (4 MB), so a stored chat picture handed over as
 * it is gets refused. Before a picture goes to Meta its real bytes are read
 * here, and unless the file is already a JPEG both take, a JPEG copy is made
 * and kept beside it, the way the small bubble copy is (lib/chat/thumbnails).
 *
 * The approved design itself is not changed: no padding, no filter, and no
 * crop unless the person chose "Fit to 4:5" in the Schedule sheet and saw the
 * result there (lib/social-publish/fit: a band of the top and/or bottom is cut,
 * never a strip added). A picture that rounding left a hair outside
 * Instagram's 4:5 … 1.91:1 range (see feedShape) is fitted to the edge of the
 * range, a squeeze of a pixel or two that nobody can see.
 *
 * What the stored row says about a file (type, size, pixels) is what the
 * browser reported for the chat copy; for a kept original it describes a
 * different file altogether. So nothing here trusts it: the decoder decides.
 */

import 'server-only'
import { storeKey } from '@/lib/chat/attachment-store'
import { feedShape } from './capabilities'
import { cropRect, type FitRect } from './fit'
import type { MediaRef, PreparedMedia } from './types'

export const PUBLISH_PICTURE = {
  /** Facebook shows photos up to 2048 px; Instagram scales anything wider than 1440 down itself. */
  maxEdge: 2048,
  /** Facebook Page photos: 4 MB. Instagram: 8 MB. One copy serves both. */
  maxBytes: 3_900_000,
  /** Past this the kept original is not read; the chat copy of it is used. */
  maxSourceBytes: 64 * 1024 * 1024,
  maxSourcePixels: 160_000_000,
} as const

/** Smaller and smaller until it fits maxBytes. The first step is the one that is used in practice. */
const LADDER: { edge: number; quality: number; chroma: '4:4:4' | '4:2:0' }[] = [
  { edge: PUBLISH_PICTURE.maxEdge, quality: 92, chroma: '4:4:4' },
  { edge: PUBLISH_PICTURE.maxEdge, quality: 86, chroma: '4:4:4' },
  { edge: PUBLISH_PICTURE.maxEdge, quality: 80, chroma: '4:2:0' },
  { edge: 1600, quality: 80, chroma: '4:2:0' },
  { edge: 1280, quality: 76, chroma: '4:2:0' },
  { edge: 1080, quality: 70, chroma: '4:2:0' },
]

/** What the decoder reads from a file. Raster types only: an SVG or a PDF is not a picture to post. */
const READABLE = new Set(['jpeg', 'png', 'webp', 'tiff', 'gif', 'heif'])

export interface PictureFacts {
  format: string
  /** As it is shown: after the turn its EXIF orientation asks for. */
  width: number
  height: number
  bytes: number
  /** Stored turned, with an EXIF note saying so. */
  turned: boolean
  /** 'srgb', 'cmyk', 'b-w' … as the decoder names it. */
  space: string | null
  /** Carries its own colour profile (a phone's Display P3, a press profile). */
  hasProfile: boolean
}

export interface CopyPlan {
  /** The stored file can go to Meta as it is. */
  asIs: boolean
  /** The 4:5 crop to cut first, in the picture's upright pixels; absent for the whole picture. */
  crop?: FitRect
  /** The size that goes out: the whole picture, drawn at this size. */
  width: number
  height: number
}

/** Decide, from what the decoder read, what the copy for Meta looks like. Pure. */
export function planPublishCopy(f: PictureFacts, maxEdge: number = PUBLISH_PICTURE.maxEdge, maxBytes: number = PUBLISH_PICTURE.maxBytes, fitY: number | null = null): CopyPlan {
  const crop = fitY == null ? null : cropRect(f.width, f.height, fitY)
  const srcW = crop?.width ?? f.width
  const srcH = crop?.height ?? f.height
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH))
  let width = Math.max(1, Math.round(srcW * scale))
  let height = Math.max(1, Math.round(srcH * scale))
  if (feedShape(width, height) === 'near') {
    // Fitted to the edge of the range, in whole numbers: 4:5 and 1.91:1 as 5/4 and 191/100.
    if (width * 5 < height * 4) height = Math.floor((width * 5) / 4)
    else width = Math.floor((height * 191) / 100)
    for (let i = 0; i < 4 && feedShape(width, height) !== 'ok'; i++) {
      if (width * 5 < height * 4) height -= 1
      else width -= 1
    }
  }
  const same = !crop && width === f.width && height === f.height
  const asIs = f.format === 'jpeg' && !f.turned && !f.hasProfile && f.space === 'srgb' && same && f.bytes <= maxBytes
  return crop ? { asIs, crop, width, height } : { asIs, width, height }
}

export type PublishCopy =
  | { ok: true; asIs: true; width: number; height: number; bytes: number }
  | { ok: true; asIs: false; data: Buffer; width: number; height: number; bytes: number }
  /** `no_decoder`: the image library is missing on this server. */
  | { ok: false; reason: 'unreadable' | 'too_big' | 'no_decoder' }

/**
 * Read a stored picture and answer the JPEG to send: the file itself when it
 * already is one Meta takes, else a copy (sRGB, white behind see-through
 * parts, turned upright, at most 2048 px on its long side, under 4 MB).
 */
export async function makePublishCopy(input: Buffer, fitY: number | null = null): Promise<PublishCopy> {
  if (input.length > PUBLISH_PICTURE.maxSourceBytes) return { ok: false, reason: 'too_big' }
  let sharp: typeof import('sharp').default
  try { sharp = (await import('sharp')).default } catch { return { ok: false, reason: 'no_decoder' } }
  // A cut-off file fails here rather than going out half grey.
  const open = () => sharp(input, { failOn: 'error', limitInputPixels: PUBLISH_PICTURE.maxSourcePixels })
  let facts: PictureFacts
  try {
    const m = await open().metadata()
    if (!m.width || !m.height || !READABLE.has(String(m.format))) return { ok: false, reason: 'unreadable' }
    const shown = m.autoOrient ?? { width: m.width, height: m.height }
    facts = {
      format: String(m.format), width: shown.width, height: shown.height, bytes: input.length,
      turned: (m.orientation ?? 1) !== 1, space: m.space ?? null, hasProfile: !!m.icc,
    }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  const first = planPublishCopy(facts, PUBLISH_PICTURE.maxEdge, PUBLISH_PICTURE.maxBytes, fitY)
  if (first.asIs) return { ok: true, asIs: true, width: first.width, height: first.height, bytes: input.length }

  try {
    for (const step of LADDER) {
      const plan = planPublishCopy(facts, step.edge, PUBLISH_PICTURE.maxBytes, fitY)
      let img = open().autoOrient()
      if (plan.crop) {
        // Turned upright first, in a pass of its own, so the crop is measured
        // on the picture as it is shown.
        const upright = await img.png({ compressionLevel: 0 }).toBuffer()
        img = sharp(upright, { limitInputPixels: PUBLISH_PICTURE.maxSourcePixels }).extract(plan.crop)
      }
      const srcW = plan.crop?.width ?? facts.width
      const srcH = plan.crop?.height ?? facts.height
      if (plan.width !== srcW || plan.height !== srcH) img = img.resize(plan.width, plan.height, { fit: 'fill' })
      const out = await img
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        // Baseline, not progressive: the plainest JPEG there is.
        .jpeg({ quality: step.quality, chromaSubsampling: step.chroma, progressive: false, optimiseCoding: true, mozjpeg: false })
        .toBuffer({ resolveWithObject: true })
      if (out.data.length <= PUBLISH_PICTURE.maxBytes) {
        return { ok: true, asIs: false, data: out.data, width: out.info.width, height: out.info.height, bytes: out.data.length }
      }
    }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  return { ok: false, reason: 'too_big' }
}

/** Where the JPEG made from a stored file is kept: beside it, always in Supabase storage. */
export function publishCopyPath(sourcePath: string, fitY: number | null = null): string {
  return fitY == null ? `${storeKey(sourcePath)}.publish.v1.jpg` : `${storeKey(sourcePath)}.publish.v1.fit45-${Math.round(fitY * 1000)}.jpg`
}

export const MEDIA_GONE = 'An approved file is no longer available. Pick another approved file or remove this destination.'
export const PICTURE_UNREADABLE = 'This picture could not be made into a JPEG, which Instagram and Facebook need. Send it again as a JPEG or PNG and approve that one.'
export const STORAGE_TROUBLE = 'Storage did not answer while this picture was being prepared. It will be tried again.'

/** The storage a picture is read from and its copy written to. */
export interface PictureFiles {
  read(path: string): Promise<{ ok: true; data: Buffer } | { ok: false; reason: 'gone' | 'too_big' | 'error' }>
  /** Storing to a path that is already there replaces it: the same bytes, made the same way. */
  write(path: string, data: Buffer): Promise<boolean>
}

/**
 * Make sure a picture reference points at a JPEG Meta takes. The kept
 * original is used when it can be read; when it cannot (a type the server
 * does not open, or too large) the chat copy of it stands in.
 */
export async function preparePicture(files: PictureFiles, ref: MediaRef): Promise<PreparedMedia> {
  if (ref.kind !== 'image' || ref.renditionOf) return { ok: true, ref }
  const sources = [ref.storagePath, ...(ref.fallbackPath && ref.fallbackPath !== ref.storagePath ? [ref.fallbackPath] : [])]
  let last: PreparedMedia = { ok: false, error: MEDIA_GONE, retryable: false, gone: true }
  for (const source of sources) {
    const file = await files.read(source)
    if (!file.ok) {
      // Storage trouble is worth another try; it is no reason to settle for the smaller copy.
      if (file.reason === 'error') return { ok: false, error: STORAGE_TROUBLE, retryable: true }
      last = file.reason === 'gone' ? { ok: false, error: MEDIA_GONE, retryable: false, gone: true } : { ok: false, error: PICTURE_UNREADABLE, retryable: false }
      continue
    }
    const fitY = ref.crop?.aspect === '4:5' ? ref.crop.y : null
    const copy = await makePublishCopy(file.data, fitY)
    if (!copy.ok) {
      // Without the image library nothing can be checked: send what is stored, as before.
      if (copy.reason === 'no_decoder') return { ok: true, ref }
      last = { ok: false, error: PICTURE_UNREADABLE, retryable: false }
      continue
    }
    const checked: MediaRef = {
      attachmentId: ref.attachmentId, kind: 'image', mime: 'image/jpeg', storagePath: source,
      width: copy.width, height: copy.height, sizeBytes: copy.bytes, renditionOf: source,
      ...(ref.crop ? { crop: ref.crop } : {}),
    }
    if (copy.asIs) return { ok: true, ref: checked }
    const path = publishCopyPath(source, fitY)
    if (!(await files.write(path, copy.data))) return { ok: false, error: STORAGE_TROUBLE, retryable: true }
    return { ok: true, ref: { ...checked, storagePath: path } }
  }
  return last
}
