import { beforeEach, describe, expect, it, vi } from 'vitest'

const { from, maybeSingle, eq, versionRow, openSiteFile, siteFileExists } = vi.hoisted(() => ({
  from: vi.fn(), maybeSingle: vi.fn(), eq: vi.fn(), versionRow: vi.fn(), openSiteFile: vi.fn(), siteFileExists: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ from }) }))
vi.mock('@/lib/design-previews/storage', () => ({ openSiteFile, siteFileExists }))

import { GET } from './route'
import { GET as GET_ROOT } from '../route'
import { forgetVersionLocations } from '@/lib/design-previews/load'
import { hashPreviewToken } from '@/lib/design-previews/token'
import { SITE_HEADERS } from '@/lib/design-previews/rules'

const token = 'a'.repeat(64)
const ID = '11111111-1111-4111-8111-111111111111'
const preview = (over: Record<string, unknown> = {}) => ({
  id: ID, client_id: 'c1', title: 'Sea Star website', kind: 'website', default_device: 'desktop', status: 'shared',
  current_version: 3, expires_at: null, revoked_at: null, ...over,
})
const get = (path: string[], init: { token?: string; headers?: Record<string, string> } = {}) => {
  const t = init.token ?? token
  return GET(new Request(`http://localhost/preview/${t}/site/${path.join('/')}`, { headers: init.headers }),
    { params: Promise.resolve({ token: t, path }) })
}
const ATTEMPT = '0123456789abcdef'
/** Where version 3's files are, as its row says: Supabase storage unless a test says R2. */
const IN_SUPABASE = { store: 'supabase', prefix: `${ID}/v3` }
const IN_R2 = { store: 'r2', prefix: `design-previews/${ID}/v3-${ATTEMPT}` }
const blobFile = (text: string, type = '') => ({ status: 200, body: new Blob([text], { type }), contentLength: String(text.length), contentRange: null })

/** The headers the brief requires on EVERY response of this route. */
function expectSandboxed(res: Response) {
  const csp = res.headers.get('content-security-policy') ?? ''
  expect(csp).toContain('sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox')
  expect(csp).not.toContain('allow-same-origin')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  for (const [key, value] of Object.entries(SITE_HEADERS)) expect(res.headers.get(key)).toBe(value)
}

beforeEach(() => {
  vi.resetAllMocks()
  forgetVersionLocations()
  const query = { select: vi.fn().mockReturnThis(), eq, maybeSingle }
  const versions = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: versionRow }
  from.mockImplementation((table: string) => (table === 'design_preview_versions' ? versions : query))
  eq.mockReturnValue(query)
  maybeSingle.mockResolvedValue({ data: preview(), error: null })
  versionRow.mockResolvedValue({ data: { storage_prefix: `${ID}/v3` }, error: null })
  openSiteFile.mockResolvedValue(blobFile('body { color: red }'))
  siteFileExists.mockResolvedValue(false)
})

describe('token validation', () => {
  it.each(['short', 'A'.repeat(64), `${'a'.repeat(63)}g`, '../' + 'a'.repeat(61), '', 'design-k7q2m9xvt4bdrzbh8pw', 'Design-k7q2m9xvt4bdrzbh8pwn',
    'design-k7q2m9xvt4bdrzbh8pwa', 'k7q2m9xvt4bdrzbh8pwn'])(
    'refuses a malformed token (%j) before reading any data', async bad => {
      const res = await get(['index.html'], { token: bad })
      expect(res.status).toBe(404)
      expect(from).not.toHaveBeenCalled()
      expect(openSiteFile).not.toHaveBeenCalled()
      expectSandboxed(res)
    })

  it('looks the token up by its hash, never by the token itself', async () => {
    await get(['style.css'])
    expect(from).toHaveBeenCalledWith('design_previews')
    expect(eq).toHaveBeenCalledWith('token_hash', hashPreviewToken(token))
    expect(eq).not.toHaveBeenCalledWith(expect.anything(), token)
  })

  it('serves a link of the readable shape the same way', async () => {
    const readable = 'elara-luxe-website-k7q2m9xvt4bdrzbh8pwn'
    const res = await get(['style.css'], { token: readable })
    expect(res.status).toBe(200)
    expect(eq).toHaveBeenCalledWith('token_hash', hashPreviewToken(readable))
    expect(eq).not.toHaveBeenCalledWith(expect.anything(), readable)
    expectSandboxed(res)
  })

  it('answers 404 for a token that matches nothing', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    const res = await get(['index.html'])
    expect(res.status).toBe(404)
    expect(openSiteFile).not.toHaveBeenCalled()
    expectSandboxed(res)
  })

  it.each([
    ['revoked', { revoked_at: '2026-12-01T00:00:00Z' }],
    ['expired', { expires_at: '2000-01-01T00:00:00Z' }],
    ['with an unreadable expiry', { expires_at: 'not a date' }],
    ['with nothing uploaded yet', { current_version: 0 }],
  ])('answers 404 for a link that is %s', async (_label, over) => {
    maybeSingle.mockResolvedValue({ data: preview(over), error: null })
    const res = await get(['index.html'])
    expect(res.status).toBe(404)
    expect(openSiteFile).not.toHaveBeenCalled()
    expectSandboxed(res)
  })

  it('answers 404 when the database cannot be read', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } })
    expect((await get(['index.html'])).status).toBe(404)
  })

  it('serves a link whose expiry is still ahead', async () => {
    maybeSingle.mockResolvedValue({ data: preview({ expires_at: '2099-01-01T00:00:00Z' }), error: null })
    expect((await get(['style.css'])).status).toBe(200)
  })
})

describe('path traversal', () => {
  it.each([
    [['..', 'index.html']],
    [['assets', '..', '..', 'v2', 'index.html']],
    [['%2e%2e', '%2e%2e', 'index.html']],
    [['%252e%252e', 'index.html']],
    [['..%2f..%2f..%2fother', 'index.html']],
    [['assets%2f..%2f..%2fx.png']],
    [['a\\..\\b.png']],
    [['%5c..%5cb.png']],
    [['.', 'index.html']],
    [['index.html%00.png']],
  ])('refuses %j without touching storage or the database', async path => {
    const res = await get(path)
    expect(res.status).toBe(404)
    expect(openSiteFile).not.toHaveBeenCalled()
    expect(siteFileExists).not.toHaveBeenCalled()
    expect(from).not.toHaveBeenCalled()
    expectSandboxed(res)
  })

  it('only ever reads inside the current version of the token\'s own preview', async () => {
    await get(['assets', 'hero.jpg'])
    expect(openSiteFile).toHaveBeenCalledTimes(1)
    expect(openSiteFile.mock.calls[0][1]).toEqual(IN_SUPABASE)
    expect(openSiteFile.mock.calls[0][2]).toBe('assets/hero.jpg')
  })

  it('will not serve a file type that is not on the allow-list, even if one is stored', async () => {
    const res = await get(['secrets.env'])
    expect(res.status).toBe(404)
    expect(openSiteFile).not.toHaveBeenCalled()
  })
})

describe('serving files', () => {
  it('sends each file with its own content type', async () => {
    for (const [path, type] of [
      [['style.css'], 'text/css; charset=utf-8'], [['runtime.js'], 'text/javascript; charset=utf-8'],
      [['assets', 'a.PNG'], 'image/png'], [['fonts', 'inter.woff2'], 'font/woff2'], [['data.json'], 'application/json; charset=utf-8'],
      [['icon.svg'], 'image/svg+xml'],
    ] as const) {
      const res = await get([...path])
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe(type)
      expectSandboxed(res)
    }
  })

  it('ignores the type storage recorded: an upload cannot pick its own content type', async () => {
    openSiteFile.mockResolvedValue(blobFile('<script>alert(1)</script>', 'text/html'))
    const res = await get(['notes.txt'])
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('adds the comment layer and the link script to an HTML page and nothing else', async () => {
    openSiteFile.mockResolvedValue(blobFile('<!doctype html><html><head><title>t</title></head><body><a href="https://wa.me/91">Chat</a><a href="#menu">Menu</a></body></html>'))
    const res = await get(['index.html'])
    const html = await res.text()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(html).toMatch(/<head><script data-cirqle-comments>[^]*?<\/script><script data-cirqle-preview>/)
    expect(html).toContain(`"/preview/${token}/site/"`)
    expect(html).toContain('<a href="#menu">Menu</a>')
    expectSandboxed(res)

    openSiteFile.mockResolvedValue(blobFile('console.log("<head>")'))
    expect(await (await get(['runtime.js'])).text()).toBe('console.log("<head>")')
  })

  it('asks storage for a byte range only for files that are not pages', async () => {
    openSiteFile.mockResolvedValue({ status: 206, body: new Blob(['ab']), contentLength: '2', contentRange: 'bytes 0-1/5000' })
    const video = await get(['intro.mp4'], { headers: { range: 'bytes=0-1' } })
    expect(openSiteFile.mock.calls[0][3]).toBe('bytes=0-1')
    expect(video.status).toBe(206)
    expect(video.headers.get('content-range')).toBe('bytes 0-1/5000')
    expect(video.headers.get('accept-ranges')).toBe('bytes')
    expectSandboxed(video)

    openSiteFile.mockResolvedValue(blobFile('<html><head></head></html>'))
    await get(['index.html'], { headers: { range: 'bytes=0-1' } })
    expect(openSiteFile.mock.calls[1][3]).toBeNull()
  })

  it('answers 404 for a file that is not in the version', async () => {
    openSiteFile.mockResolvedValue(null)
    const res = await get(['missing.png'])
    expect(res.status).toBe(404)
    expectSandboxed(res)
  })
})

describe('which store a version is read from', () => {
  it('reads a version kept in R2 from its own folder there, under the same headers', async () => {
    versionRow.mockResolvedValue({ data: { storage_prefix: `r2:design-previews/${ID}/v3-${ATTEMPT}` }, error: null })
    const res = await get(['assets', 'hero.jpg'])
    expect(res.status).toBe(200)
    expect(openSiteFile.mock.calls[0][1]).toEqual(IN_R2)
    expect(openSiteFile.mock.calls[0][2]).toBe('assets/hero.jpg')
    expectSandboxed(res)
    // The browser is never sent to the store: the bytes come through this route.
    expect(res.headers.get('location')).toBeNull()
  })

  it('looks a folder up in R2 too', async () => {
    versionRow.mockResolvedValue({ data: { storage_prefix: `r2:design-previews/${ID}/v3-${ATTEMPT}` }, error: null })
    siteFileExists.mockResolvedValue(true)
    const res = await get(['about'])
    expect(siteFileExists.mock.calls[0][1]).toEqual(IN_R2)
    expect(res.status).toBe(307)
    expectSandboxed(res)
  })

  it.each([
    ['another preview\'s folder', `r2:design-previews/22222222-2222-4222-8222-222222222222/v3-${ATTEMPT}`],
    ['another version\'s folder', `${ID}/v2`],
    ['a chat file\'s place in the same bucket', `r2:${ID}/v3-${ATTEMPT}`],
    ['a path that climbs out', `r2:design-previews/${ID}/v3-${ATTEMPT}/../..`],
    ['nothing', ''],
  ])('serves nothing when the version\'s row names %s', async (_label, storagePrefix) => {
    versionRow.mockResolvedValue({ data: { storage_prefix: storagePrefix }, error: null })
    const res = await get(['index.html'])
    expect(res.status).toBe(404)
    expect(openSiteFile).not.toHaveBeenCalled()
    expectSandboxed(res)
  })

  it('serves nothing when the version has no row', async () => {
    versionRow.mockResolvedValue({ data: null, error: null })
    const res = await get(['index.html'])
    expect(res.status).toBe(404)
    expect(openSiteFile).not.toHaveBeenCalled()
    expectSandboxed(res)
  })

  it('asks where a version is once, not for every file of the page', async () => {
    await get(['index.html'])
    await get(['style.css'])
    await get(['assets', 'hero.jpg'])
    expect(versionRow).toHaveBeenCalledTimes(1)
    expect(openSiteFile).toHaveBeenCalledTimes(3)
  })

  it('asks once even when a page\'s files are all requested at the same moment', async () => {
    const results = await Promise.all([get(['index.html']), get(['style.css']), get(['runtime.js']), get(['assets', 'hero.jpg'])])
    expect(results.map(r => r.status)).toEqual([200, 200, 200, 200])
    expect(versionRow).toHaveBeenCalledTimes(1)
  })

  it('does not remember "not found": a database that could not be read is asked again', async () => {
    versionRow.mockResolvedValue({ data: null, error: { message: 'timeout' } })
    expect((await get(['style.css'])).status).toBe(404)
    versionRow.mockResolvedValue({ data: { storage_prefix: `${ID}/v3` }, error: null })
    expect((await get(['style.css'])).status).toBe(200)
    expect(versionRow).toHaveBeenCalledTimes(2)
  })

  it('answers 404, not an error page, when the lookup itself throws', async () => {
    versionRow.mockRejectedValue(new Error('socket hang up'))
    const res = await get(['style.css'])
    expect(res.status).toBe(404)
    expectSandboxed(res)
  })

  it('still checks the link on every request, whatever it remembers about the files', async () => {
    await get(['style.css'])
    maybeSingle.mockResolvedValue({ data: preview({ revoked_at: '2026-12-01T00:00:00Z' }), error: null })
    const res = await get(['style.css'])
    expect(res.status).toBe(404)
    expect(openSiteFile).toHaveBeenCalledTimes(1)
  })
})

describe('folders', () => {
  it('sends a folder that has an index.html on to that page', async () => {
    siteFileExists.mockResolvedValue(true)
    const res = await get(['about'])
    expect(siteFileExists.mock.calls[0][1]).toEqual(IN_SUPABASE)
    expect(siteFileExists.mock.calls[0][2]).toBe('about/index.html')
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe(`/preview/${token}/site/about/index.html`)
    expectSandboxed(res)
  })

  it('answers 404 for a folder without one', async () => {
    const res = await get(['nothing-here'])
    expect(res.status).toBe(404)
    expectSandboxed(res)
  })
})

describe('/preview/<token>/site with no path', () => {
  const root = (t: string) => GET_ROOT(new Request(`http://localhost/preview/${t}/site`), { params: Promise.resolve({ token: t }) })

  it('goes to index.html, where the token is checked', async () => {
    const res = await root(token)
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe(`/preview/${token}/site/index.html`)
    expectSandboxed(res)
  })

  it('answers 404 for a malformed token', async () => {
    const res = await root('nope')
    expect(res.status).toBe(404)
    expectSandboxed(res)
  })
})
