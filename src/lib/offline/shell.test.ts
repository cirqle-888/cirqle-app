import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { appFilesAmong } from './shell'

const ORIGIN = 'https://app.cirqle.work'

describe('appFilesAmong', () => {
  it('keeps only this site\'s own build files, once each', () => {
    expect(appFilesAmong([
      '/_next/static/chunks/a.js',
      `${ORIGIN}/_next/static/chunks/a.js`,
      '/_next/static/css/b.css?dpl=1',
      '/api/chat/messages',
      'https://elsewhere.example/_next/static/chunks/x.js',
      null, undefined, '',
    ], ORIGIN)).toEqual([
      `${ORIGIN}/_next/static/chunks/a.js`,
      `${ORIGIN}/_next/static/css/b.css?dpl=1`,
    ])
  })
})

/* The worker itself is a plain script in public/. It is run here against a
   stand-in for the browser's worker scope: a cache made of Maps and a network
   that the test switches off. */

type Asked = string | { url: string }
type WorkerEvent = Record<string, unknown>
type Handler = (event: WorkerEvent) => void

class FakeCache {
  map = new Map<string, Response>()
  private key(k: Asked) { return new URL(typeof k === 'string' ? k : k.url, ORIGIN).href }
  async match(k: Asked) { return this.map.get(this.key(k))?.clone() }
  async put(k: Asked, res: Response) { this.map.set(this.key(k), res) }
  async delete(k: Asked) { return this.map.delete(this.key(k)) }
  async keys() { return [...this.map.keys()].map(url => ({ url })) }
}

function page(body: string, init: { status?: number; type?: string; redirected?: boolean; contentType?: string } = {}) {
  const res = new Response(body, { status: init.status ?? 200, headers: { 'content-type': init.contentType ?? 'text/html; charset=utf-8' } })
  Object.defineProperty(res, 'type', { value: init.type ?? 'basic' })
  Object.defineProperty(res, 'redirected', { value: init.redirected ?? false })
  const clone = res.clone.bind(res)
  res.clone = () => {
    const c = clone()
    Object.defineProperty(c, 'type', { value: init.type ?? 'basic' })
    Object.defineProperty(c, 'redirected', { value: init.redirected ?? false })
    return c
  }
  return res
}

function startWorker() {
  const handlers = new Map<string, Handler>()
  const stores = new Map<string, FakeCache>()
  const net = { online: true, calls: [] as string[], answer: (url: string): Response => page(`live ${url}`) }
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (name: string, fn: Handler) => handlers.set(name, fn),
    skipWaiting: () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
    registration: { showNotification: async () => {} },
  }
  const caches = {
    open: async (name: string) => { if (!stores.has(name)) stores.set(name, new FakeCache()); return stores.get(name)! },
    delete: async (name: string) => stores.delete(name),
  }
  const fetchFn = async (req: Asked) => {
    const url = new URL(typeof req === 'string' ? req : req.url, ORIGIN).href
    net.calls.push(url)
    if (!net.online) throw new TypeError('Failed to fetch')
    return net.answer(url)
  }
  const src = readFileSync(path.resolve(__dirname, '../../../public/push-sw.js'), 'utf8')
  new Function('self', 'caches', 'fetch', 'Response', 'URL', src)(scope, caches, fetchFn, Response, URL)

  /** Send a request through the worker. `undefined` = the worker left it to the browser. */
  async function request(pathOrUrl: string, opts: { mode?: string; method?: string } = {}): Promise<Response | undefined> {
    let answer: Promise<Response> | undefined
    const waits: Promise<unknown>[] = []
    handlers.get('fetch')!({
      request: { url: new URL(pathOrUrl, ORIGIN).href, method: opts.method ?? 'GET', mode: opts.mode ?? 'no-cors' },
      respondWith: (p: Promise<Response>) => { answer = Promise.resolve(p) },
      waitUntil: (p: Promise<unknown>) => { waits.push(p) },
    })
    if (!answer) return undefined
    const res = await answer
    await Promise.all(waits)
    return res
  }
  async function message(data: unknown) {
    const waits: Promise<unknown>[] = []
    handlers.get('message')!({ data, waitUntil: (p: Promise<unknown>) => { waits.push(p) } })
    await Promise.all(waits)
  }
  return { net, stores, request, message }
}

describe('push-sw.js: opening with no connection', () => {
  let w: ReturnType<typeof startWorker>
  beforeEach(() => { w = startWorker() })
  const nav = (p: string) => w.request(p, { mode: 'navigate' })

  it('with a connection, Chat always comes from the server', async () => {
    await nav('/dashboard/chat')
    w.net.answer = () => page('newer')
    expect(await (await nav('/dashboard/chat'))!.text()).toBe('newer')
  })

  it('with no connection, Chat opens from the page kept on the device', async () => {
    w.net.answer = () => page('chat page')
    await nav('/dashboard/chat?source=pwa')
    w.net.online = false
    expect(await (await nav('/dashboard/chat'))!.text()).toBe('chat page')
    expect(await (await nav('/dashboard/chat?c=abc'))!.text()).toBe('chat page')
  })

  it('with no connection, any other app page leads to Chat', async () => {
    await nav('/dashboard/chat')
    w.net.online = false
    for (const p of ['/', '/dashboard', '/dashboard/invoices']) {
      const res = (await nav(p))!
      expect(res.status).toBe(302)
      expect(new URL(res.headers.get('location')!, ORIGIN).pathname).toBe('/dashboard/chat')
    }
  })

  it('with nothing kept, a failed page fails as it always did', async () => {
    w.net.online = false
    await expect(nav('/dashboard/chat')).rejects.toThrow()
    await expect(nav('/dashboard/invoices')).rejects.toThrow()
  })

  it('keeps only a whole page of our own: not a redirect to the login, an error, or another page', async () => {
    w.net.answer = () => page('login', { redirected: true })
    await nav('/dashboard/chat')
    w.net.answer = () => page('broken', { status: 500 })
    await nav('/dashboard/chat')
    w.net.answer = () => page('{}', { contentType: 'application/json' })
    await nav('/dashboard/chat')
    w.net.answer = () => page('invoices')
    await nav('/dashboard/invoices')
    w.net.online = false
    await expect(nav('/dashboard/chat')).rejects.toThrow()
  })

  it('leaves alone everything that is not an app page or an app file', async () => {
    expect(await nav('/login')).toBeUndefined()
    expect(await nav('/portal/abc')).toBeUndefined()
    expect(await nav('/preview/abc')).toBeUndefined()
    expect(await w.request('/api/chat/messages')).toBeUndefined()
    expect(await w.request('/dashboard/chat')).toBeUndefined() // a data request, not a page load
    expect(await w.request('/dashboard/chat', { mode: 'navigate', method: 'POST' })).toBeUndefined()
    expect(await w.request('https://elsewhere.example/_next/static/x.js')).toBeUndefined()
    expect(w.net.calls).toEqual([])
  })

  it('reads an app file from the device after the first time', async () => {
    await w.request('/_next/static/chunks/a.js')
    w.net.online = false
    expect(await (await w.request('/_next/static/chunks/a.js'))!.text()).toContain('live')
    expect(w.net.calls.length).toBe(1)
    await expect(w.request('/_next/static/chunks/never-seen.js')).rejects.toThrow()
  })

  it('sign out and view-as remove the kept page, not the app files', async () => {
    await nav('/dashboard/chat')
    await w.request('/_next/static/chunks/a.js')
    await w.message({ type: 'cirqle:shell-clear' })
    w.net.online = false
    await expect(nav('/dashboard/chat')).rejects.toThrow()
    expect(await w.request('/_next/static/chunks/a.js')).toBeDefined()
  })

  it('warming fetches the files the page names, and the Chat page when none is kept', async () => {
    await w.message({
      type: 'cirqle:shell-warm', onChat: true,
      urls: ['/_next/static/chunks/a.js', '/api/secret', 'https://elsewhere.example/_next/static/x.js'],
    })
    expect(w.net.calls.sort()).toEqual([`${ORIGIN}/_next/static/chunks/a.js`, `${ORIGIN}/dashboard/chat`])
    w.net.online = false
    expect(await nav('/dashboard/chat')).toBeDefined()
    expect(await w.request('/_next/static/chunks/a.js')).toBeDefined()
  })

  it('warming away from Chat does not ask for the Chat page', async () => {
    await w.message({ type: 'cirqle:shell-warm', onChat: false, urls: [] })
    expect(w.net.calls).toEqual([])
  })

  it('when too many files are kept, the oldest go first and never one the page is using', async () => {
    const files = w.stores
    await w.request('/_next/static/chunks/in-use.js')
    for (let i = 0; i < 905; i++) await w.request(`/_next/static/chunks/old-${i}.js`)
    await w.message({ type: 'cirqle:shell-warm', onChat: false, urls: ['/_next/static/chunks/in-use.js'] })
    const kept = [...files.get('cirqle-shell-files-v1')!.map.keys()]
    expect(kept.length).toBe(900)
    expect(kept).toContain(`${ORIGIN}/_next/static/chunks/in-use.js`)
    expect(kept).not.toContain(`${ORIGIN}/_next/static/chunks/old-0.js`)
    expect(kept).toContain(`${ORIGIN}/_next/static/chunks/old-904.js`)
  })
})
