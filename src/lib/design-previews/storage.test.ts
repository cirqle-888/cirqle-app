/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const r2 = vi.hoisted(() => ({ get: vi.fn(), size: vi.fn(), put: vi.fn(), del: vi.fn() }))
vi.mock('@/lib/r2/objects', () => ({ r2Get: r2.get, r2ObjectSize: r2.size, r2Put: r2.put, r2Delete: r2.del }))

import { clearSite, openSiteFile, siteFileExists } from './storage'
import type { SiteLocation } from './rules'

/**
 * Reading a version back, from whichever store its row names. (Writing one is
 * covered with the upload action, in the client page's actions.test.ts.)
 */
const ID = '11111111-1111-4111-8111-111111111111'
const IN_R2: SiteLocation = { store: 'r2', prefix: `design-previews/${ID}/v3-0123456789abcdef` }
const IN_SUPABASE: SiteLocation = { store: 'supabase', prefix: `${ID}/v3` }

/** A Supabase client that fails the test if storage is touched. */
const untouchable: any = { storage: { from: () => { throw new Error('Supabase storage must not be read for an R2 version') } } }

function supabase(files: Record<string, string>) {
  const calls: { op: string; arg: unknown }[] = []
  const bucket = {
    download: async (key: string) => {
      calls.push({ op: 'download', arg: key })
      return key in files ? { data: new Blob([files[key]]), error: null } : { data: null, error: { message: 'Object not found' } }
    },
    createSignedUrl: async (key: string) => {
      calls.push({ op: 'sign', arg: key })
      return key in files ? { data: { signedUrl: `https://storage.test/${key}?token=t` }, error: null } : { data: null, error: { message: 'Object not found' } }
    },
    list: async (folder: string, options?: { search?: string }) => {
      calls.push({ op: 'list', arg: folder })
      const names = Object.keys(files).filter(k => k.startsWith(`${folder}/`)).map(k => k.slice(folder.length + 1))
      const wanted = names.filter(n => !options?.search || n.includes(options.search))
      return { data: wanted.map(n => (n.includes('/') ? { name: n.split('/')[0], id: null } : { name: n, id: 'obj' })), error: null }
    },
    remove: async (keys: string[]) => { calls.push({ op: 'remove', arg: keys }); for (const k of keys) delete files[k]; return { data: [], error: null } },
  }
  return { admin: { storage: { from: () => bucket } } as any, calls }
}

beforeEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

describe('openSiteFile, for a version in R2', () => {
  it('reads the file from the version\'s own folder and passes it on unread', async () => {
    r2.get.mockResolvedValue(new Response('body{}', { status: 200, headers: { 'content-length': '6' } }))
    const file = await openSiteFile(untouchable, IN_R2, 'assets/site.css')
    expect(r2.get).toHaveBeenCalledWith(`${IN_R2.prefix}/assets/site.css`, undefined)
    expect(file).toMatchObject({ status: 200, contentLength: '6', contentRange: null })
    expect(await new Response(file!.body).text()).toBe('body{}')
  })

  it('asks R2 for the byte range a video player asked for', async () => {
    r2.get.mockResolvedValue(new Response('ab', { status: 206, headers: { 'content-length': '2', 'content-range': 'bytes 0-1/5000' } }))
    const file = await openSiteFile(untouchable, IN_R2, 'intro.mp4', 'bytes=0-1')
    expect(r2.get).toHaveBeenCalledWith(`${IN_R2.prefix}/intro.mp4`, 'bytes=0-1')
    expect(file).toMatchObject({ status: 206, contentLength: '2', contentRange: 'bytes 0-1/5000' })
  })

  it('passes a refused range on without a body', async () => {
    r2.get.mockResolvedValue(new Response('x', { status: 416, headers: { 'content-range': 'bytes */5000' } }))
    expect(await openSiteFile(untouchable, IN_R2, 'intro.mp4', 'bytes=9999-')).toMatchObject({ status: 416, body: null, contentRange: 'bytes */5000' })
  })

  it.each([404, 403, 500])('is "not there" when R2 answers %d, and R2\'s own error page is never sent on', async status => {
    r2.get.mockResolvedValue(new Response('<Error><Code>AccessDenied</Code><BucketName>cirqle-chat-files</BucketName></Error>', { status }))
    expect(await openSiteFile(untouchable, IN_R2, 'index.html')).toBeNull()
  })

  it('is "not there" when R2 is not set up or cannot be reached', async () => {
    r2.get.mockResolvedValue(null)
    expect(await openSiteFile(untouchable, IN_R2, 'index.html')).toBeNull()
  })
})

describe('openSiteFile, for a version in Supabase storage', () => {
  it('downloads the file from the private bucket, and never asks R2', async () => {
    const { admin, calls } = supabase({ [`${ID}/v3/index.html`]: '<html></html>' })
    const file = await openSiteFile(admin, IN_SUPABASE, 'index.html')
    expect(calls).toEqual([{ op: 'download', arg: `${ID}/v3/index.html` }])
    expect(file).toMatchObject({ status: 200, contentLength: '13' })
    expect(r2.get).not.toHaveBeenCalled()
  })

  it('fetches a byte range through a short-lived signed address', async () => {
    const { admin } = supabase({ [`${ID}/v3/intro.mp4`]: 'abcde' })
    const fetchMock = vi.fn(async () => new Response('ab', { status: 206, headers: { 'content-range': 'bytes 0-1/5' } }))
    vi.stubGlobal('fetch', fetchMock)
    const file = await openSiteFile(admin, IN_SUPABASE, 'intro.mp4', 'bytes=0-1')
    expect(fetchMock).toHaveBeenCalledWith(`https://storage.test/${ID}/v3/intro.mp4?token=t`, { headers: { Range: 'bytes=0-1' }, cache: 'no-store' })
    expect(file).toMatchObject({ status: 206, contentRange: 'bytes 0-1/5' })
  })

  it('is "not there" for a file the version does not hold', async () => {
    const { admin } = supabase({})
    expect(await openSiteFile(admin, IN_SUPABASE, 'missing.png')).toBeNull()
    expect(await openSiteFile(admin, IN_SUPABASE, 'missing.mp4', 'bytes=0-1')).toBeNull()
  })
})

describe('siteFileExists', () => {
  it('asks R2 whether the object is there', async () => {
    r2.size.mockResolvedValue(120)
    expect(await siteFileExists(untouchable, IN_R2, 'about/index.html')).toBe(true)
    expect(r2.size).toHaveBeenCalledWith(`${IN_R2.prefix}/about/index.html`)
    r2.size.mockResolvedValue(null)
    expect(await siteFileExists(untouchable, IN_R2, 'nothing/index.html')).toBe(false)
  })

  it('counts an empty file in R2 as there', async () => {
    r2.size.mockResolvedValue(0)
    expect(await siteFileExists(untouchable, IN_R2, 'about/index.html')).toBe(true)
  })

  it('looks in the Supabase bucket for a version kept there', async () => {
    const { admin } = supabase({ [`${ID}/v3/about/index.html`]: 'x' })
    expect(await siteFileExists(admin, IN_SUPABASE, 'about/index.html')).toBe(true)
    expect(await siteFileExists(admin, IN_SUPABASE, 'contact/index.html')).toBe(false)
    expect(r2.size).not.toHaveBeenCalled()
  })
})

describe('clearSite', () => {
  const files = [{ entry: 'a', path: 'index.html', size: 1 }, { entry: 'b', path: 'assets/hero.jpg', size: 1 }]

  it('removes the named files from an R2 folder, and nothing else', async () => {
    r2.del.mockResolvedValue(true)
    await clearSite(untouchable, IN_R2, files)
    expect(r2.del.mock.calls.map(c => c[0]).sort()).toEqual([`${IN_R2.prefix}/assets/hero.jpg`, `${IN_R2.prefix}/index.html`])
  })

  it('does not fail the request when R2 will not remove a file', async () => {
    r2.del.mockResolvedValue(false)
    await expect(clearSite(untouchable, IN_R2, files)).resolves.toBeUndefined()
  })

  it('empties the whole folder of a Supabase version, whatever is in it', async () => {
    const stored = { [`${ID}/v3/index.html`]: 'x', [`${ID}/v3/left-over.html`]: 'x', [`${ID}/v2/index.html`]: 'keep' }
    const { admin } = supabase(stored)
    await clearSite(admin, IN_SUPABASE, [])
    expect(Object.keys(stored)).toEqual([`${ID}/v2/index.html`])
    expect(r2.del).not.toHaveBeenCalled()
  })
})
