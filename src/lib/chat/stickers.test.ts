import { describe, expect, it } from 'vitest'
import { looksLikeSticker, readSticker, stickerExt, stickerIdOf, stickerReaction } from './stickers'

const ID = '0b6a1c1e-8a0e-4d61-9a5f-1f2a3b4c5d6e'

describe('sticker reactions', () => {
  it('round-trips an id', () => {
    expect(stickerIdOf(stickerReaction(ID))).toBe(ID)
  })
  it('ignores ordinary emoji and bad ids', () => {
    expect(stickerIdOf('👍')).toBeNull()
    expect(stickerIdOf('sticker:not-a-uuid')).toBeNull()
  })
})

describe('looksLikeSticker', () => {
  it('treats any small WebP as a sticker', () => {
    expect(looksLikeSticker({ type: 'image/webp', size: 80_000 })).toBe(true)
  })
  it('treats a small square PNG as a sticker', () => {
    expect(looksLikeSticker({ type: 'image/png', size: 90_000 }, { width: 512, height: 512 })).toBe(true)
  })
  it('does not treat a photo as a sticker', () => {
    expect(looksLikeSticker({ type: 'image/jpeg', size: 400_000 }, { width: 1600, height: 1200 })).toBe(false)
    expect(looksLikeSticker({ type: 'image/png', size: 90_000 }, { width: 512, height: 300 })).toBe(false)
    expect(looksLikeSticker({ type: 'image/png', size: 90_000 })).toBe(false)
  })
  it('refuses files over the size limit and non-images', () => {
    expect(looksLikeSticker({ type: 'image/webp', size: 5_000_000 })).toBe(false)
    expect(looksLikeSticker({ type: 'application/pdf', size: 1000 })).toBe(false)
  })
})

describe('helpers', () => {
  it('picks an extension', () => {
    expect(stickerExt('image/webp')).toBe('webp')
    expect(stickerExt('image/PNG')).toBe('png')
  })
  it('reads the sticker marker on a message', () => {
    expect(readSticker({ sticker: { id: ID } })).toEqual({ id: ID })
    expect(readSticker({})).toBeNull()
    expect(readSticker(null)).toBeNull()
  })
})
