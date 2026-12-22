import { createClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real supabase-js, with a stand-in network: what it does without a connection is the point.
const kept = vi.hoisted(() => new Map<string, string>())
const net = vi.hoisted(() => ({ auth: async (): Promise<Response> => { throw new TypeError('Network request failed') }, app: async (_: RequestInit): Promise<Response> => new Response() }))
vi.mock('../src/supabase', () => ({
  get supabase() { return client },
}))
let client: ReturnType<typeof createClient>

import { api, Offline, SignedOut } from '../src/api'

const now = () => Math.floor(Date.now() / 1000)
const session = (expiresAt: number, token = 'h.p.s') => ({
  access_token: token, refresh_token: 'r1', token_type: 'bearer', expires_at: expiresAt, expires_in: 3600, user: { id: 'u1' },
})
const KEY = 'sb-test-auth-token'
const renewed = () => Response.json(session(now() + 3600, 'n.e.w'))
const json = (body: unknown, status = 200) => Response.json(body, { status })

beforeEach(() => {
  kept.clear()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => (url.includes('/auth/v1/') ? net.auth() : net.app(init))))
  net.auth = async () => { throw new TypeError('Network request failed') }
  net.app = async () => json({ ok: true, data: 1 })
  client = createClient('https://test.supabase.co', 'k', {
    auth: {
      persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: async k => kept.get(k) ?? null, setItem: async (k, v) => { kept.set(k, v) }, removeItem: async k => { kept.delete(k) } },
    },
  })
})

describe('asking the server', () => {
  it('sends the token in its own header, never as a cookie', async () => {
    kept.set(KEY, JSON.stringify(session(now() + 3600)))
    let sent = new Headers()
    net.app = async init => { sent = new Headers(init.headers); return json({ ok: true, data: 1 }) }
    expect(await api.get('me')).toEqual({ ok: true, data: 1 })
    expect(sent.get('authorization')).toBe('Bearer h.p.s')
    expect(sent.get('cookie')).toBeNull()
  })

  it('an expired sign-in with no connection is offline, not signed out, and stays on the phone', async () => {
    vi.useFakeTimers() // the library tries for half a minute before giving up
    try {
      kept.set(KEY, JSON.stringify(session(now() - 100)))
      const asked = expect(api.get('me')).rejects.toBeInstanceOf(Offline)
      await vi.advanceTimersByTimeAsync(60_000)
      await asked
      expect(kept.has(KEY)).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('a refused renewal is signed out', async () => {
    kept.set(KEY, JSON.stringify(session(now() - 100)))
    net.auth = async () => json({ code: 'refresh_token_not_found', message: 'Invalid Refresh Token' }, 400)
    await expect(api.get('me')).rejects.toBeInstanceOf(SignedOut)
  })

  it('no sign-in at all is signed out', async () => {
    await expect(api.get('me')).rejects.toBeInstanceOf(SignedOut)
  })

  it('a 401 renews once and asks again; a second one is signed out', async () => {
    kept.set(KEY, JSON.stringify(session(now() + 3600)))
    net.auth = async () => renewed()
    const tokens: (string | null)[] = []
    net.app = async init => {
      tokens.push(new Headers(init.headers).get('authorization'))
      return tokens.length === 1 ? json({ ok: false }, 401) : json({ ok: true, data: 2 })
    }
    expect(await api.get('me')).toEqual({ ok: true, data: 2 })
    expect(tokens).toEqual(['Bearer h.p.s', 'Bearer n.e.w'])
    net.app = async () => json({ ok: false }, 401)
    await expect(api.get('me')).rejects.toBeInstanceOf(SignedOut)
  })

  it('a busy server, a broken one or a Wi-Fi login page is offline', async () => {
    kept.set(KEY, JSON.stringify(session(now() + 3600)))
    for (const res of [json({}, 429), json({}, 503), new Response('<html>', { headers: { 'content-type': 'text/html' } })]) {
      net.app = async () => res
      await expect(api.get('me')).rejects.toBeInstanceOf(Offline)
    }
  })

  it('what the server says no to is passed on', async () => {
    kept.set(KEY, JSON.stringify(session(now() + 3600)))
    net.app = async () => json({ ok: false, error: 'Which chat?' }, 400)
    expect(await api.get('messages')).toEqual({ ok: false, error: 'Which chat?' })
  })
})
