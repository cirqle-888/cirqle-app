import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { r2Delete, r2Get, r2ObjectSize, r2Put } from './objects'

/**
 * The server's own requests to R2 (design previews). What is checked here is
 * what each one sends and how it reads the answer; that the signature itself
 * is right is sign.test.ts's job.
 */
const ENV = {
  R2_ACCOUNT_ID: 'abc123def456', R2_BUCKET: 'cirqle-chat-files',
  R2_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE', R2_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
}
const KEY = 'design-previews/11111111-1111-4111-8111-111111111111/v3-0123456789abcdef/assets/hero (1).jpg'
const PATH = '/cirqle-chat-files/design-previews/11111111-1111-4111-8111-111111111111/v3-0123456789abcdef/assets/hero%20%281%29.jpg'

const fetchMock = vi.fn()
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const [name, value] of Object.entries(ENV)) { saved[name] = process.env[name]; process.env[name] = value }
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  for (const name of Object.keys(ENV)) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name] }
  vi.unstubAllGlobals()
})

/** The request the last call made. */
function sent() {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers?: Record<string, string> }]
  return { url: new URL(url), init }
}

describe('r2Put', () => {
  it('PUTs the bytes to the object\'s own signed address, with its content type', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    const bytes = new Uint8Array([1, 2, 3])
    expect(await r2Put(KEY, bytes, 'image/jpeg')).toBe(true)
    const { url, init } = sent()
    expect(url.origin).toBe('https://abc123def456.r2.cloudflarestorage.com')
    expect(url.pathname).toBe(PATH)
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/)
    expect(init.method).toBe('PUT')
    expect(init.body).toBe(bytes)
    expect(init.headers).toEqual({ 'content-type': 'image/jpeg' })
    expect(init.cache).toBe('no-store')
  })

  it('never puts the secret in the address', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    await r2Put(KEY, new Uint8Array([1]), 'image/jpeg')
    expect(fetchMock.mock.calls[0][0]).not.toContain(ENV.R2_SECRET_ACCESS_KEY)
    expect(fetchMock.mock.calls[0][0]).not.toContain(encodeURIComponent(ENV.R2_SECRET_ACCESS_KEY))
  })

  it.each([403, 500, 503])('is false when R2 answers %d', async status => {
    fetchMock.mockResolvedValue(new Response('no', { status }))
    expect(await r2Put(KEY, new Uint8Array([1]), 'image/jpeg')).toBe(false)
  })

  it('is false, not an exception, when R2 cannot be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    expect(await r2Put(KEY, new Uint8Array([1]), 'image/jpeg')).toBe(false)
  })
})

describe('r2Get', () => {
  it('GETs the whole object and hands the answer back unread', async () => {
    fetchMock.mockResolvedValue(new Response('hello', { status: 200, headers: { 'content-length': '5' } }))
    const res = await r2Get(KEY)
    expect(res!.status).toBe(200)
    expect(res!.bodyUsed).toBe(false)
    expect(await res!.text()).toBe('hello')
    const { url, init } = sent()
    expect(url.pathname).toBe(PATH)
    expect(init.method ?? 'GET').toBe('GET')
    expect(init.headers).toBeUndefined()
    expect(init.cache).toBe('no-store')
  })

  it('passes a byte range on, and the partial answer back', async () => {
    fetchMock.mockResolvedValue(new Response('he', { status: 206, headers: { 'content-range': 'bytes 0-1/5' } }))
    const res = await r2Get(KEY, 'bytes=0-1')
    expect(sent().init.headers).toEqual({ Range: 'bytes=0-1' })
    expect(res!.status).toBe(206)
    expect(res!.headers.get('content-range')).toBe('bytes 0-1/5')
  })

  it('hands back a 404 as it came, for the caller to read', async () => {
    fetchMock.mockResolvedValue(new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }))
    expect((await r2Get(KEY))!.status).toBe(404)
  })

  it('is null when R2 cannot be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    expect(await r2Get(KEY)).toBeNull()
  })
})

describe('r2Delete', () => {
  it('sends DELETE to the object\'s signed address', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await r2Delete(KEY)).toBe(true)
    const { url, init } = sent()
    expect(url.pathname).toBe(PATH)
    expect(init.method).toBe('DELETE')
  })

  it('counts an object that is already gone as removed', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }))
    expect(await r2Delete(KEY)).toBe(true)
  })

  it('is false when R2 refuses, or cannot be reached', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }))
    expect(await r2Delete(KEY)).toBe(false)
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    expect(await r2Delete(KEY)).toBe(false)
  })
})

describe('a different link for each thing asked', () => {
  it('signs PUT, GET, HEAD and DELETE of the same key differently', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 200, headers: { 'content-length': '1' } }))
    await r2Put(KEY, new Uint8Array([1]), 'image/jpeg')
    await r2Get(KEY)
    await r2ObjectSize(KEY)
    await r2Delete(KEY)
    const signatures = fetchMock.mock.calls.map(call => new URL(call[0] as string).searchParams.get('X-Amz-Signature'))
    expect(new Set(signatures).size).toBe(4)
  })
})

describe('when R2 is not set up', () => {
  it.each(Object.keys(ENV))('makes no request at all if %s is missing', async name => {
    delete process.env[name]
    expect(await r2Put(KEY, new Uint8Array([1]), 'image/jpeg')).toBe(false)
    expect(await r2Get(KEY)).toBeNull()
    expect(await r2Delete(KEY)).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
