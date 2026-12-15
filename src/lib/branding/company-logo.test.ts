import { describe, it, expect, vi, beforeEach } from 'vitest'

const rows: { key: string; value: string }[] = []
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ from: () => ({ select: () => ({ in: async () => ({ data: rows }) }) }) }),
}))
const safePublicFetch = vi.fn()
vi.mock('@/lib/safe-fetch', () => ({ safePublicFetch: (...a: unknown[]) => safePublicFetch(...a) }))

import { loadDocumentLogo } from './company-logo'

const png = (bytes: number[]) => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } })

describe('loadDocumentLogo', () => {
  beforeEach(() => { rows.length = 0; safePublicFetch.mockReset(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('skips a dead link and uses the next logo that loads', async () => {
    // What production held: a website build file that no longer exists, and a real upload.
    rows.push(
      { key: 'logo_url', value: 'https://www.cirqle.work/assets/cirqle-logo-BgicE1pT.png' },
      { key: 'logo_url_dark', value: 'https://x.supabase.co/storage/v1/object/public/company-branding/logo_url_dark/a.png' },
    )
    safePublicFetch.mockImplementation(async (u: URL) =>
      u.hostname === 'www.cirqle.work' ? new Response('<html>404</html>', { status: 404, headers: { 'content-type': 'text/html' } }) : png([1, 2, 3]))

    const logo = await loadDocumentLogo()
    expect(logo?.type).toBe('image/png')
    expect(new Uint8Array(logo!.body as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('does not count an HTML "not found" page answered with 200 as a logo', async () => {
    rows.push({ key: 'logo_url', value: 'https://www.cirqle.work/gone.png' })
    safePublicFetch.mockResolvedValue(new Response('<html></html>', { headers: { 'content-type': 'text/html' } }))
    expect(await loadDocumentLogo()).toBeNull()
  })

  it('returns null when nothing is set or the host is unreachable', async () => {
    expect(await loadDocumentLogo()).toBeNull()
    rows.push({ key: 'logo_url', value: 'https://down.example/logo.png' })
    safePublicFetch.mockRejectedValue(new Error('timeout'))
    expect(await loadDocumentLogo()).toBeNull()
  })

  it('reads a logo stored as a data: URL', async () => {
    rows.push({ key: 'logo_url', value: 'data:image/png;base64,' + Buffer.from([9, 8]).toString('base64') })
    expect((await loadDocumentLogo())?.type).toBe('image/png')
    expect(safePublicFetch).not.toHaveBeenCalled()
  })
})
