/**
 * Chat stickers: shared rules for the browser and the server.
 *
 * A sticker is a small picture sent without a bubble. Each person keeps their
 * own library (table chat_stickers). Sending one makes an ordinary 'file'
 * message whose metadata says `sticker`, pointing at the library file. A
 * sticker can also be a reaction: the reaction's value is `sticker:<id>`.
 */

export const STICKER_REACTION_PREFIX = 'sticker:'
/** A sticker is small: WhatsApp's are about 100 KB; animated ones up to 500 KB. */
export const MAX_STICKER_BYTES = 1024 * 1024
/** How many stickers one person can keep. */
export const MAX_STICKERS = 300
export const STICKER_MIME = ['image/webp', 'image/png', 'image/gif', 'image/jpeg'] as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function stickerReaction(id: string): string {
  return `${STICKER_REACTION_PREFIX}${id}`
}

/** The sticker id inside a reaction value, or null for an ordinary emoji. */
export function stickerIdOf(reaction: string): string | null {
  if (!reaction.startsWith(STICKER_REACTION_PREFIX)) return null
  const id = reaction.slice(STICKER_REACTION_PREFIX.length)
  return UUID.test(id) ? id : null
}

export function isStickerMime(mime: string | null | undefined): boolean {
  return !!mime && (STICKER_MIME as readonly string[]).includes(mime.toLowerCase())
}

/**
 * Whether a pasted picture is probably a sticker rather than a photo.
 * WhatsApp stickers are WebP, or arrive as a square picture of at most 512 px
 * when copied from WhatsApp Desktop or Web.
 */
export function looksLikeSticker(file: { type: string; size: number }, size?: { width: number; height: number } | null): boolean {
  if (!isStickerMime(file.type) || file.size > MAX_STICKER_BYTES) return false
  if (file.type.toLowerCase() === 'image/webp') return true
  if (!size) return false
  const square = Math.abs(size.width - size.height) <= Math.max(2, size.width * 0.02)
  return square && size.width <= 600
}

/** File extension for a sticker's stored file. */
export function stickerExt(mime: string): string {
  const m = mime.toLowerCase()
  return m === 'image/webp' ? 'webp' : m === 'image/png' ? 'png' : m === 'image/gif' ? 'gif' : 'jpg'
}

export interface StickerMeta { id: string }

/** The sticker marker on a message, if it is one. */
export function readSticker(metadata: Record<string, unknown> | null | undefined): StickerMeta | null {
  const s = (metadata as { sticker?: unknown } | null | undefined)?.sticker
  if (!s || typeof s !== 'object') return null
  const id = (s as { id?: unknown }).id
  return typeof id === 'string' ? { id } : null
}
