import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/(dashboard)/dashboard/chat/actions', () => ({ getAttachmentUrl: vi.fn() }))
vi.mock('@/lib/native', () => ({ isNative: () => false }))
vi.mock('@/lib/native-files', () => ({ deliverFile: vi.fn(), openInBrowser: vi.fn() }))

import { deviceFrom, renameForType } from './attachment-media'

describe('deviceFrom', () => {
  it('knows an iPhone, an iPad that says it is a Mac, and Android', () => {
    expect(deviceFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iphone')
    expect(deviceFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('iphone')
    expect(deviceFrom('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android')
  })
  it('a Mac or Windows computer is a computer', () => {
    expect(deviceFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('computer')
    expect(deviceFrom('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('computer')
  })
})

describe('renameForType', () => {
  it('a WebP turned into a photo gets the right ending', () => {
    expect(renameForType('Dubai morning routine.webp', 'image/jpeg')).toBe('Dubai morning routine.jpg')
    expect(renameForType('logo.webp', 'image/png')).toBe('logo.png')
    expect(renameForType('no-ending', 'image/jpeg')).toBe('no-ending.jpg')
  })
  it('leaves other files alone', () => {
    expect(renameForType('clip.mp4', 'video/mp4')).toBe('clip.mp4')
    expect(renameForType('pic.webp', 'image/webp')).toBe('pic.webp')
  })
})
