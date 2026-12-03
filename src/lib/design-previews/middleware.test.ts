import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// A visitor with no session at all: a client opening the link they were sent.
const mocks = vi.hoisted(() => ({ getClaims: vi.fn() }))
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getClaims: mocks.getClaims, getUser: vi.fn(), signOut: vi.fn() }, from: vi.fn(), rpc: vi.fn() }),
}))
import { updateSession } from '@/lib/supabase/middleware'

const token = 'a'.repeat(64)
let ip = 0
/** Each test gets its own address: the limiter counts per address and lives for the whole file. */
const visitor = () => `203.0.113.${++ip}`
const open = (path: string, from: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  updateSession(new NextRequest(`https://cirqle.test${path}`, { method: init.method, headers: { 'x-forwarded-for': from, ...init.headers } }))

beforeEach(() => { mocks.getClaims.mockResolvedValue({ data: null }) })

describe('design previews are open to someone who is not signed in', () => {
  it('lets the viewer, the feedback action and every file through without a redirect to /login', async () => {
    const from = visitor()
    for (const path of [`/preview/${token}`, `/preview/${token}/site`, `/preview/${token}/site/index.html`, `/preview/${token}/site/runtime.js`,
      `/preview/${token}/site/assets/fonts/inter.woff2`, `/preview/${token}/site/css/main.css`, `/preview/${token}/site/intro.mp4`]) {
      const res = await open(path, from)
      expect(res.headers.get('location'), path).toBeNull()
      expect(res.status, path).toBe(200)
    }
    const action = await open(`/preview/${token}`, from, { method: 'POST', headers: { 'next-action': 'abc' } })
    expect(action.status).toBe(200)
  })

  it('still sends the dashboard to /login', async () => {
    const res = await open('/dashboard/clients', visitor())
    expect(res.headers.get('location')).toContain('/login')
  })

  it('does not open a path that only looks like a preview', async () => {
    expect((await open('/previews', visitor())).headers.get('location')).toContain('/login')
    expect((await open('/preview', visitor())).headers.get('location')).toContain('/login')
  })
})

describe('the public rate limit and a design\'s own files', () => {
  it('does not count the files of a design: one page view asks for many at once', async () => {
    const from = visitor()
    for (let i = 0; i < 150; i++) expect((await open(`/preview/${token}/site/chunks/part-${i}.js`, from)).status).toBe(200)
    // The viewer page itself is still inside its budget afterwards.
    expect((await open(`/preview/${token}`, from)).status).toBe(200)
  })

  it('still limits the viewer page and its feedback action', async () => {
    const from = visitor()
    for (let i = 0; i < 60; i++) expect((await open(`/preview/${token}`, from)).status).toBe(200)
    expect((await open(`/preview/${token}`, from)).status).toBe(429)
    expect((await open(`/preview/${token}`, from, { method: 'POST', headers: { 'next-action': 'abc' } })).status).toBe(429)
  })

  it('treats a link of the readable shape the same way', async () => {
    const readable = 'elara-luxe-website-k7q2m9xvt4bdrzbh8pwn'
    const from = visitor()
    expect((await open(`/preview/${readable}`, from)).headers.get('location')).toBeNull()
    for (let i = 0; i < 150; i++) expect((await open(`/preview/${readable}/site/chunks/part-${i}.js`, from)).status).toBe(200)
    for (let i = 0; i < 59; i++) expect((await open(`/preview/${readable}`, from)).status).toBe(200)
    expect((await open(`/preview/${readable}`, from)).status).toBe(429)
  })

  it('only exempts a real token\'s site folder, not anything shaped a little like it', async () => {
    const from = visitor()
    for (let i = 0; i < 60; i++) await open('/preview/not-a-token/site/a.js', from)
    expect((await open('/preview/not-a-token/site/a.js', from)).status).toBe(429)
  })
})
