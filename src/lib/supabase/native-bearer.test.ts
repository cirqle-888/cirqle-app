import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const sent = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => sent.headers, cookies: async () => ({ getAll: () => [], set: () => {} }) }))

import { nativeBearer } from './native-bearer'
import { updateSession } from './middleware'
import { createClient } from './server'

// A real ES256 key and real tokens, so the library's own signature check runs.
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
function token(sub: string, { key = privateKey, exp = Math.floor(Date.now() / 1000) + 3600 } = {}) {
  const body = `${b64({ alg: 'ES256', kid: 'k1', typ: 'JWT' })}.${b64({ sub, exp, role: 'authenticated' })}`
  return `${body}.${sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}
const PATH = '/api/native/v1/me'
const app = (t: string) => ({ 'x-cirqle-native': '1', authorization: `Bearer ${t}` })

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://test.supabase.co')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key')
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('jwks')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', key_ops: ['verify'] }] })
    return Response.json({ message: 'no' }, { status: 401 })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('where the phone app\'s token is accepted', () => {
  it('only on its own routes, only with its header, only shaped like a token', () => {
    const h = (o: Record<string, string>) => new Headers(o)
    expect(nativeBearer(h(app('a.b.c')), PATH)).toBe('a.b.c')
    expect(nativeBearer(h(app('a.b.c')), '/dashboard')).toBeNull()
    expect(nativeBearer(h(app('a.b.c')), null)).toBeNull()
    expect(nativeBearer(h({ authorization: 'Bearer a.b.c' }), PATH)).toBeNull()
    expect(nativeBearer(h(app('a.b')), PATH)).toBeNull()
    expect(nativeBearer(h({ 'x-cirqle-native': '1' }), PATH)).toBeNull()
  })
})

describe('the proxy', () => {
  const ask = (path: string, headers: Record<string, string>) => updateSession(new NextRequest(`https://app.test${path}`, { headers }))
  it('lets a verified token through and answers anything else with a plain 401', async () => {
    expect((await ask(PATH, app(token('u1')))).status).toBe(200)
    for (const t of [token('u1', { key: other }), token('u1', { exp: 1000 })]) {
      const res = await ask(PATH, app(t))
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ ok: false, error: 'Signed out.' })
    }
    expect((await ask(PATH, { 'x-cirqle-native': '1' })).status).toBe(401)
  })
  it('does not take the token anywhere else in the app', async () => {
    const res = await ask('/dashboard', app(token('u1')))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toContain('/login')
  })
})

describe('createClient', () => {
  it('answers for the token sent, and sends it to the database', async () => {
    const t = token('u2')
    sent.headers = new Headers({ ...app(t), 'x-request-path': PATH })
    const db = await createClient()
    expect((await db.auth.getClaims()).data?.claims.sub).toBe('u2')
    const query = db.from('employees').select('id') as unknown as { headers: Headers }
    expect(query.headers.get('authorization')).toBe(`Bearer ${t}`)
  })
  it('a forged or expired token is nobody', async () => {
    for (const t of [token('u2', { key: other }), token('u2', { exp: 1000 })]) {
      sent.headers = new Headers({ ...app(t), 'x-request-path': PATH })
      expect((await (await createClient()).auth.getClaims()).data?.claims?.sub).toBeUndefined()
    }
  })
  it('without one it is the browser\'s cookie client as before', async () => {
    sent.headers = new Headers({ 'x-request-path': '/dashboard' })
    expect((await (await createClient()).auth.getClaims()).data).toBeNull()
  })
})
