import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { appFilesAmong, chatMediaAmong, MEDIA_WARM_MAX } from './shell'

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
  async function request(pathOrUrl: string, opts: { mode?: string; method?: string; range?: string; destination?: string } = {}): Promise<Response | undefined> {
    let answer: Promise<Response> | undefined
    const waits: Promise<unknown>[] = []
    handlers.get('fetch')!({
      request: {
        url: new URL(pathOrUrl, ORIGIN).href, method: opts.method ?? 'GET', mode: opts.mode ?? 'no-cors',
        destination: opts.destination ?? '', headers: new Headers(opts.range ? { range: opts.range } : {}),
      },
      respondWith: (p: Promise<Response>) => { answer = Promise.resolve(p) },
      waitUntil: (p: Promise<unknown>) => { waits.push(p) },
    })
    if (!answer) return undefined
    const res = await answer
    await Promise.all(waits)
    return res
  }
  /** The worker's answer to a page, without waiting for the work it carries on with. */
  async function answerOnly(pathOrUrl: string): Promise<Response | undefined> {
    let answer: Promise<Response> | undefined
    handlers.get('fetch')!({
      request: { url: new URL(pathOrUrl, ORIGIN).href, method: 'GET', mode: 'navigate', destination: 'document', headers: new Headers() },
      respondWith: (p: Promise<Response>) => { answer = Promise.resolve(p) },
      waitUntil: () => {},
    })
    return answer
  }
  async function message(data: unknown) {
    const waits: Promise<unknown>[] = []
    handlers.get('message')!({ data, waitUntil: (p: Promise<unknown>) => { waits.push(p) } })
    await Promise.all(waits)
  }
  return { net, stores, request, message, answerOnly }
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

  it('opening the app on a slow connection: Chat from the device after 3 seconds, kept fresh underneath', async () => {
    w.net.answer = () => page('kept chat')
    await nav('/dashboard/chat')
    vi.useFakeTimers()
    try {
      let release!: () => void
      w.net.answer = () => new Promise<Response>(r => { release = () => r(page('fresh chat')) }) as unknown as Response
      let settled: Response | undefined
      let done = false
      const first = new Promise<void>(resolve => {
        // The worker's answer, before the server's has come.
        void w.answerOnly('/dashboard/chat').then(res => { settled = res; done = true; resolve() })
      })
      await vi.advanceTimersByTimeAsync(2900)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(200)
      await first
      expect(await settled!.text()).toBe('kept chat')
      release()
      await vi.advanceTimersByTimeAsync(10)
      // The late answer was kept for the next start.
      w.net.online = false
      vi.useRealTimers()
      expect(await (await nav('/dashboard/chat'))!.text()).toBe('fresh chat')
    } finally { vi.useRealTimers() }
  })

  it('opening the app on a slow connection from the dashboard leads to Chat; other pages still wait', async () => {
    await nav('/dashboard/chat')
    vi.useFakeTimers()
    try {
      let release!: () => void
      w.net.answer = (url: string) => new Promise<Response>(r => { release = () => r(page(`live ${url}`)) }) as unknown as Response
      const start = w.answerOnly('/dashboard')
      await vi.advanceTimersByTimeAsync(3100)
      const res = await start
      expect(res!.status).toBe(302)
      release()
      let other: Response | undefined
      void w.answerOnly('/dashboard/invoices').then(r => { other = r })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(other).toBeUndefined()
      release()
      await vi.advanceTimersByTimeAsync(1)
      expect(await other!.text()).toContain('/dashboard/invoices')
    } finally { vi.useRealTimers() }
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

describe('push-sw.js: chat pictures and voice notes with no connection', () => {
  let w: ReturnType<typeof startWorker>
  beforeEach(() => { w = startWorker() })
  const FILE = 'https://proj.supabase.co/storage/v1/object/sign/chat-attachments/room-1/pic.webp'
  const media = (body: string, init: { contentType?: string; status?: number; type?: string; length?: number } = {}) => {
    const res = new Response(body, {
      status: init.status ?? 200,
      headers: { 'content-type': init.contentType ?? 'image/webp', 'content-length': String(init.length ?? body.length) },
    })
    Object.defineProperty(res, 'type', { value: init.type ?? 'cors' })
    const clone = res.clone.bind(res)
    res.clone = () => { const c = clone(); Object.defineProperty(c, 'type', { value: init.type ?? 'cors' }); return c }
    return res
  }
  const kept = () => [...(w.stores.get('cirqle-chat-media-v1')?.map.keys() ?? [])]

  it('keeps voice notes named ahead of time, once, and they play offline', async () => {
    const NOTE = 'https://proj.supabase.co/storage/v1/object/sign/chat-attachments/room-1/note.webm'
    w.net.answer = () => media('voice', { contentType: 'audio/webm' })
    await w.message({ type: 'cirqle:media-warm', urls: [`${NOTE}?token=a`, `${NOTE}?token=b`, 'https://other.example/x.webm', `${NOTE}?token=c&download=x`] })
    expect(kept()).toEqual([NOTE])
    expect(w.net.calls).toHaveLength(1)
    w.net.online = false
    const res = await w.request(`${NOTE}?token=z`, { destination: 'audio' })
    expect(await res!.text()).toBe('voice')
  })

  it('does not keep a file named ahead of time that is too large or not a sound or picture', async () => {
    w.net.answer = () => media('x', { contentType: 'application/pdf' })
    await w.message({ type: 'cirqle:media-warm', urls: [`${FILE}?token=a`] })
    w.net.answer = () => media('x', { contentType: 'audio/webm', length: 20 * 1024 * 1024 })
    await w.message({ type: 'cirqle:media-warm', urls: [`${FILE.replace('pic.webp', 'big.webm')}?token=a`] })
    expect(kept()).toEqual([])
  })

  it('keeps a picture the first time it is shown, under its address without the signature', async () => {
    w.net.answer = () => media('picture')
    const res = await w.request(`${FILE}?token=aaa`, { destination: 'image' })
    expect(await res!.text()).toBe('picture')
    expect(kept()).toEqual([FILE])
  })

  it('with no connection the picture still shows, even through a link signed another day', async () => {
    w.net.answer = () => media('picture')
    await w.request(`${FILE}?token=aaa`, { destination: 'image' })
    w.net.online = false
    w.net.calls.length = 0
    const res = await w.request(`${FILE}?token=bbb`, { destination: 'image' })
    expect(await res!.text()).toBe('picture')
    expect(w.net.calls).toEqual([])
  })

  it('a voice note plays from the device: the player gets the part it asked for', async () => {
    w.net.answer = () => media('0123456789', { contentType: 'audio/webm' })
    // The first play goes out as before, and a whole copy is kept beside it.
    await w.request(`${FILE}?token=aaa`, { destination: 'audio', range: 'bytes=0-' })
    expect(kept()).toEqual([FILE])
    w.net.online = false
    const all = await w.request(`${FILE}?token=aaa`, { destination: 'audio', range: 'bytes=0-' })
    expect(all!.status).toBe(206)
    expect(all!.headers.get('content-range')).toBe('bytes 0-9/10')
    expect(await all!.text()).toBe('0123456789')
    const part = await w.request(`${FILE}?token=aaa`, { destination: 'audio', range: 'bytes=2-5' })
    expect(part!.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await part!.text()).toBe('2345')
    const tail = await w.request(`${FILE}?token=aaa`, { destination: 'audio', range: 'bytes=-3' })
    expect(await tail!.text()).toBe('789')
    const past = await w.request(`${FILE}?token=aaa`, { destination: 'audio', range: 'bytes=50-' })
    expect(past!.status).toBe(416)
  })

  it('does not keep an error, a file it cannot read, a large file or something that is not a picture or sound', async () => {
    w.net.answer = () => media('expired', { status: 400 })
    await w.request(`${FILE}?token=old`, { destination: 'image' })
    w.net.answer = () => media('hidden', { type: 'opaque' })
    await w.request(`${FILE}?token=a`, { destination: 'image' })
    w.net.answer = () => media('huge', { length: 13 * 1024 * 1024 })
    await w.request(`${FILE}?token=a`, { destination: 'image' })
    w.net.answer = () => media('%PDF', { contentType: 'application/pdf' })
    await w.request(`${FILE}?token=a`)
    expect(kept()).toEqual([])
  })

  it('leaves alone videos, save links, other buckets and other sites', async () => {
    expect(await w.request(`${FILE}?token=a`, { destination: 'video' })).toBeUndefined()
    expect(await w.request(`${FILE}?token=a&download=pic.webp`)).toBeUndefined()
    expect(await w.request('https://proj.supabase.co/storage/v1/object/sign/payslips/x.pdf?token=a')).toBeUndefined()
    expect(await w.request('https://proj.supabase.co/rest/v1/messages')).toBeUndefined()
    expect(await w.request('https://evil.example/storage/v1/object/sign/chat-attachments/x.webp')).toBeUndefined()
    expect(w.net.calls).toEqual([])
  })

  it('when the store will not give a readable copy, the request goes out as it always did', async () => {
    let asked = 0
    w.net.answer = () => { asked++; if (asked === 1) throw new TypeError('CORS'); return media('plain', { type: 'opaque' }) }
    const res = await w.request(`${FILE}?token=a`, { destination: 'image' })
    expect(await res!.text()).toBe('plain')
    expect(kept()).toEqual([])
  })

  it('keeps at most 500 files: the oldest go first', async () => {
    const base = 'https://proj.supabase.co/storage/v1/object/sign/chat-attachments/room-1/'
    w.net.answer = () => media('p')
    for (let i = 0; i < 503; i++) await w.request(`${base}${i}.webp?token=a`, { destination: 'image' })
    const names = kept()
    expect(names.length).toBe(500)
    expect(names[0]).toBe(`${base}3.webp`)
  })

  it('sign out removes what was kept', async () => {
    const src = readFileSync(path.resolve(__dirname, './shell.ts'), 'utf8')
    expect(src).toContain("caches.delete('cirqle-chat-media-v1')")
  })
})

describe('chatMediaAmong', () => {
  const base = 'https://abc.supabase.co/storage/v1/object/sign/chat-attachments/c1/'
  it('keeps signed chat files only, once each', () => {
    expect(chatMediaAmong([
      `${base}a.webm?token=1`, `${base}a.webm?token=1`,
      `${base}b.webm?token=2&download=b.webm`,
      'https://abc.supabase.co/storage/v1/object/sign/avatars/x.png?token=3',
      'https://evil.example/storage/v1/object/sign/chat-attachments/c1/x.webm',
      'http://abc.supabase.co/storage/v1/object/sign/chat-attachments/c1/x.webm',
      null, 'not a url',
    ])).toEqual([`${base}a.webm?token=1`])
  })
  it('asks for at most MEDIA_WARM_MAX at a time', () => {
    const many = Array.from({ length: 50 }, (_, i) => `${base}${i}.webm?token=${i}`)
    expect(chatMediaAmong(many)).toHaveLength(MEDIA_WARM_MAX)
  })
})
