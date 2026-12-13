/**
 * Design Tools → Sizes: the sizes each platform wants, and where a picture
 * goes inside one when it is cropped to fill or fitted with a border.
 */

export interface SizePreset { id: string; group: string; label: string; w: number; h: number }

export const SIZE_PRESETS: SizePreset[] = [
  { id: 'ig-square', group: 'Instagram', label: 'Post, square', w: 1080, h: 1080 },
  { id: 'ig-portrait', group: 'Instagram', label: 'Post, portrait 4:5', w: 1080, h: 1350 },
  { id: 'ig-story', group: 'Instagram', label: 'Story or reel cover', w: 1080, h: 1920 },
  { id: 'ig-profile', group: 'Instagram', label: 'Profile picture', w: 320, h: 320 },
  { id: 'fb-post', group: 'Facebook', label: 'Post, landscape', w: 1200, h: 630 },
  { id: 'fb-cover', group: 'Facebook', label: 'Page cover', w: 1640, h: 624 },
  { id: 'fb-event', group: 'Facebook', label: 'Event cover', w: 1920, h: 1005 },
  { id: 'wa-status', group: 'WhatsApp', label: 'Status', w: 1080, h: 1920 },
  { id: 'wa-dp', group: 'WhatsApp', label: 'Profile picture', w: 640, h: 640 },
  { id: 'yt-thumb', group: 'YouTube', label: 'Thumbnail', w: 1280, h: 720 },
  { id: 'yt-banner', group: 'YouTube', label: 'Channel banner', w: 2560, h: 1440 },
  { id: 'li-post', group: 'LinkedIn', label: 'Post', w: 1200, h: 627 },
  { id: 'li-banner', group: 'LinkedIn', label: 'Profile banner', w: 1584, h: 396 },
  { id: 'gbp-cover', group: 'Google Business', label: 'Cover photo', w: 1024, h: 576 },
  { id: 'a4', group: 'Print (300 dpi)', label: 'A4 flyer', w: 2480, h: 3508 },
  { id: 'a5', group: 'Print (300 dpi)', label: 'A5 flyer', w: 1748, h: 2480 },
  { id: 'a3', group: 'Print (300 dpi)', label: 'A3 poster', w: 3508, h: 4961 },
]

export type FitMode = 'fill' | 'fit'

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Where a source picture is drawn on a target canvas.
 * fill: covers the whole target, cropped around the centre (or the focus point, 0–1).
 * fit:  the whole picture shows, with a border colour around it.
 */
export function placeImage(srcW: number, srcH: number, dstW: number, dstH: number, mode: FitMode, focusX = 0.5, focusY = 0.5): Rect {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return { x: 0, y: 0, w: 0, h: 0 }
  const scale = mode === 'fill' ? Math.max(dstW / srcW, dstH / srcH) : Math.min(dstW / srcW, dstH / srcH)
  const w = srcW * scale, h = srcH * scale
  if (mode === 'fit') return { x: (dstW - w) / 2, y: (dstH - h) / 2, w, h }
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const x = clamp(dstW / 2 - focusX * w, dstW - w, 0)
  const y = clamp(dstH / 2 - focusY * h, dstH - h, 0)
  return { x, y, w, h }
}

export type OutFormat = 'image/jpeg' | 'image/png' | 'image/webp'

export const FORMATS: { id: OutFormat; label: string; ext: string }[] = [
  { id: 'image/jpeg', label: 'JPG (smallest for photos)', ext: 'jpg' },
  { id: 'image/png', label: 'PNG (sharp text, keeps transparency)', ext: 'png' },
  { id: 'image/webp', label: 'WebP (small, for websites)', ext: 'webp' },
]

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** "poster.png" + preset → "poster-ig-story.jpg". */
export function outName(srcName: string, presetId: string, ext: string): string {
  const base = (srcName || 'image').replace(/\.[^.]+$/, '').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image'
  return `${base}-${presetId}.${ext}`
}
