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

describe('saving in the phone app', () => {
  const ref = { id: 'a1', name: 'poster.png', mimeType: 'image/png', url: 'https://files.example/shown.png' }

  async function load(o: { gallery: () => Promise<boolean>; link?: boolean }) {
    vi.resetModules()
    const deliverFile = vi.fn(async () => true)
    const saveToGallery = vi.fn(o.gallery)
    vi.doMock('@/lib/native', () => ({ isNative: () => true }))
    vi.doMock('@/lib/native-files', () => ({ deliverFile, openInBrowser: vi.fn(), saveToGallery }))
    vi.doMock('@/app/(dashboard)/dashboard/chat/actions', () => ({
      getAttachmentUrl: vi.fn(async () => o.link === false
        ? { ok: false, error: 'No connection' }
        : { ok: true, data: { url: 'https://files.example/fresh.png' } }),
    }))
    const fetched: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      fetched.push(url)
      return new Response(new Blob(['png-bytes'], { type: 'image/png' }))
    }))
    const mod = await import('./attachment-media')
    return { mod, deliverFile, saveToGallery, fetched }
  }

  it('Save puts a PNG in the gallery as a PNG, with no share sheet', async () => {
    const { mod, deliverFile, saveToGallery } = await load({ gallery: async () => true })
    expect(await mod.saveAttachment(ref)).toBe('gallery')
    const [file, name] = saveToGallery.mock.calls[0] as unknown as [File, string]
    expect(file.type).toBe('image/png')
    expect(name).toBe('poster.png')
    expect(deliverFile).not.toHaveBeenCalled()
  })

  it('an older copy of the app falls back to the share sheet', async () => {
    const { mod, deliverFile } = await load({ gallery: async () => false })
    expect(await mod.saveAttachment(ref)).toBe('saved')
    expect(deliverFile).toHaveBeenCalledTimes(1)
  })

  it('a refused permission is reported, and nothing else opens', async () => {
    const { mod, deliverFile } = await load({ gallery: async () => { throw Object.assign(new Error('no'), { code: 'DENIED' }) } })
    expect(await mod.saveAttachment(ref)).toBe('denied')
    expect(deliverFile).not.toHaveBeenCalled()
  })

  it('Share still opens the share sheet', async () => {
    const { mod, deliverFile, saveToGallery } = await load({ gallery: async () => true })
    expect(await mod.shareAttachment(ref)).toBe('shared')
    expect(saveToGallery).not.toHaveBeenCalled()
    expect(deliverFile).toHaveBeenCalledTimes(1)
  })

  it('with no fresh link, the picture as shown is saved', async () => {
    const { mod, fetched } = await load({ gallery: async () => true, link: false })
    expect(await mod.saveAttachment(ref)).toBe('gallery')
    expect(fetched).toEqual(['https://files.example/shown.png'])
  })
})
