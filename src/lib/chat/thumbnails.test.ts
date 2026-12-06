import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({ after: vi.fn() }))

import { THUMB_FROM_BYTES, thumbPathFor, wantsThumb } from './thumbnails'

const row = (over: Partial<{ storage_path: string; mime_type: string | null; size_bytes: number | null }> = {}) => ({
  storage_path: 'conv-1/abc/photo.webp', mime_type: 'image/webp', size_bytes: 200 * 1024, ...over,
})

describe('thumbnails', () => {
  it('the small copy sits beside the picture', () => {
    expect(thumbPathFor('conv-1/abc/photo.webp')).toBe('conv-1/abc/photo.webp.thumb.webp')
  })

  it('a still picture big enough gets one', () => {
    expect(wantsThumb(row())).toBe(true)
    expect(wantsThumb(row({ mime_type: 'image/jpeg' }))).toBe(true)
  })

  it('small pictures, GIFs, SVGs, videos, files and R2 files do not', () => {
    expect(wantsThumb(row({ size_bytes: THUMB_FROM_BYTES - 1 }))).toBe(false)
    expect(wantsThumb(row({ size_bytes: null }))).toBe(false)
    expect(wantsThumb(row({ mime_type: 'image/gif' }))).toBe(false)
    expect(wantsThumb(row({ mime_type: 'image/svg+xml' }))).toBe(false)
    expect(wantsThumb(row({ mime_type: 'video/mp4' }))).toBe(false)
    expect(wantsThumb(row({ mime_type: null }))).toBe(false)
    expect(wantsThumb(row({ storage_path: 'r2:conv-1/abc/big.png' }))).toBe(false)
  })
})
