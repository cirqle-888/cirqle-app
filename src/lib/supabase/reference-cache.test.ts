import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// A stand-in for Next's data cache: shared by "every instance", emptied by tag.
const next = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; tags: string[] }>(),
  refuseRevalidate: false,
  revalidated: [] as { tag: string; profile: unknown }[],
  // Callbacks handed to after(); `noRequest` = after() throws (outside a request).
  afterQueue: [] as (() => void)[],
  noRequest: false,
}))
vi.mock('next/server', () => ({
  after: (cb: () => void) => {
    if (next.noRequest) throw new Error('`after` was called outside a request scope')
    next.afterQueue.push(cb)
  },
}))
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[], opts?: { tags?: string[] }) => async () => {
    const key = JSON.stringify(keyParts)
    const hit = next.store.get(key)
    if (hit) return hit.value
    const value = await fn()
    next.store.set(key, { value, tags: opts?.tags ?? [] })
    return value
  },
  revalidateTag: (tag: string, profile: unknown) => {
    if (next.refuseRevalidate) throw new Error('revalidateTag cannot be called during render')
    next.revalidated.push({ tag, profile })
    for (const [key, entry] of next.store) if (entry.tags.includes(tag)) next.store.delete(key)
  },
}))

import { invalidateReference, permissionEpoch, referenceFetch, resetReferenceMemory } from './reference-cache'
import { REFERENCE_TTL } from './reference-rules'

const BASE = 'https://x.supabase.co/rest/v1'
const read = (table: string, select = 'id,name') => `${BASE}/${table}?select=${encodeURIComponent(select)}`

/** A fake Supabase: answers every read with a counter, so a reused answer is visible. */
function fakeSupabase() {
  const calls: { method: string; url: string }[] = []
  let failNext = false
  const base = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ method, url: String(input) })
    if (failNext) { failNext = false; return new Response(JSON.stringify({ message: 'boom' }), { status: 500 }) }
    if (method === 'GET') {
      return new Response(JSON.stringify([{ n: calls.length }]), {
        status: 200, headers: { 'content-type': 'application/json', 'content-range': '0-0/1' },
      })
    }
    return new Response(null, { status: 204 })
  }) as unknown as typeof fetch
  return { base, calls, fail: () => { failNext = true }, reads: () => calls.filter(c => c.method === 'GET').length }
}

const json = async (r: Response) => JSON.stringify(await r.json())

beforeEach(() => {
  next.store.clear(); next.refuseRevalidate = false; next.revalidated.length = 0
  next.afterQueue.length = 0; next.noRequest = false
  resetReferenceMemory()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-10T10:00:00.500Z'))
  vi.stubEnv('SUPABASE_REFERENCE_CACHE', '')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

describe('reference cache: reads', () => {
  it('answers the same read again without asking Supabase', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    const first = await json(await f(read('services'), { method: 'GET', headers: { accept: 'application/json' } }))
    const again = await json(await f(read('services'), { method: 'GET', headers: { accept: 'application/json' } }))
    expect(again).toBe(first)
    expect(db.reads()).toBe(1)
  })

  it('hands back status and the headers supabase-js reads', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('services'), { method: 'GET' })
    const again = await f(read('services'), { method: 'GET' })
    expect(again.status).toBe(200)
    expect(again.headers.get('content-range')).toBe('0-0/1')
    expect(again.headers.get('content-type')).toContain('application/json')
  })

  it('keeps different requests apart: another filter, another Accept, another Range', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('services'), { method: 'GET' })
    await f(`${read('services')}&id=eq.1`, { method: 'GET' })
    await f(read('services'), { method: 'GET', headers: { accept: 'application/vnd.pgrst.object+json' } })
    await f(read('services'), { method: 'GET', headers: { range: '0-999' } })
    expect(db.reads()).toBe(4)
  })

  it('asks again once the reuse window has passed, and never serves the old answer after it', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    const first = await json(await f(read('employees', 'id,cqid'), { method: 'GET' }))
    vi.advanceTimersByTime(REFERENCE_TTL.employees * 1000 + 1)
    const later = await json(await f(read('employees', 'id,cqid'), { method: 'GET' }))
    expect(later).not.toBe(first)
    expect(db.reads()).toBe(2)
  })

  it('does not remember a failed read', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    db.fail()
    expect((await f(read('services'), { method: 'GET' })).status).toBe(500)
    expect((await f(read('services'), { method: 'GET' })).status).toBe(200)
    expect(db.reads()).toBe(2)
  })

  it('a signed-in person\'s own client never reads from the cache', async () => {
    const db = fakeSupabase()
    const session = referenceFetch({ cacheReads: false }, db.base)
    await session(read('services'), { method: 'GET' })
    await session(read('services'), { method: 'GET' })
    expect(db.reads()).toBe(2)
  })

  it('leaves everything that is not reference data alone', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    for (const table of ['messages', 'conversation_members', 'tasks', 'clients', 'company_settings']) {
      await f(read(table), { method: 'GET' }); await f(read(table), { method: 'GET' })
    }
    await f(`${read('employees', 'id,cqid,is_archived')}&auth_id=eq.me`, { method: 'GET' })
    await f(`${read('employees', 'id,cqid,is_archived')}&auth_id=eq.me`, { method: 'GET' })
    await f(read('employees', 'id,base_salary'), { method: 'GET' })
    await f(read('employees', 'id,base_salary'), { method: 'GET' })
    expect(db.reads()).toBe(14)
  })

  it('can be switched off: every read goes to Supabase', async () => {
    vi.stubEnv('SUPABASE_REFERENCE_CACHE', 'off')
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('services'), { method: 'GET' }); await f(read('services'), { method: 'GET' })
    expect(db.reads()).toBe(2)
  })
})

describe('reference cache: every write empties what it changed', () => {
  const tables = Object.keys(REFERENCE_TTL)
  const selectFor = (t: string) => (t === 'employees' ? 'id,cqid' : 'id,name')

  it.each(tables.flatMap(t => ['POST', 'PATCH', 'DELETE'].map(m => [t, m] as const)))(
    '%s: a %s through the service-role client is seen by the very next read', async (table, method) => {
      const db = fakeSupabase()
      const f = referenceFetch({ cacheReads: true }, db.base)
      const before = await json(await f(read(table, selectFor(table)), { method: 'GET' }))
      await f(`${BASE}/${table}?id=eq.1`, { method, body: '{}' })
      const after = await json(await f(read(table, selectFor(table)), { method: 'GET' }))
      expect(after).not.toBe(before)
      expect(db.reads()).toBe(2)
    })

  it.each(tables)('%s: a write through a signed-in person\'s client empties it too', async table => {
    const db = fakeSupabase()
    const admin = referenceFetch({ cacheReads: true }, db.base)
    const session = referenceFetch({ cacheReads: false }, db.base)
    await admin(read(table, selectFor(table)), { method: 'GET' })
    await session(`${BASE}/${table}`, { method: 'POST', body: '{}' })
    await admin(read(table, selectFor(table)), { method: 'GET' })
    expect(db.reads()).toBe(2)
  })

  it('empties with expire: 0 — the old rows are never served once more', async () => {
    const db = fakeSupabase()
    await referenceFetch({ cacheReads: false }, db.base)(`${BASE}/services`, { method: 'POST', body: '{}' })
    expect(next.revalidated.length).toBeGreaterThan(0)
    for (const r of next.revalidated) expect(r.profile).toEqual({ expire: 0 })
  })

  it('a write to one table also empties reads that embed it', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    const q = read('designation_permissions', 'allowed,permission:permission_id(key)')
    await f(q, { method: 'GET' })
    await f(`${BASE}/permissions?id=eq.1`, { method: 'PATCH', body: '{}' })
    await f(q, { method: 'GET' })
    expect(db.reads()).toBe(2)
  })

  it('a write that FAILED still empties the cache (it may have landed)', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('services'), { method: 'GET' })
    const throwing = referenceFetch({ cacheReads: true }, (async () => { throw new Error('timeout') }) as unknown as typeof fetch)
    await expect(throwing(`${BASE}/services`, { method: 'POST', body: '{}' })).rejects.toThrow('timeout')
    await f(read('services'), { method: 'GET' })
    expect(db.reads()).toBe(2)
  })

  it('a write on ANOTHER server instance is seen here on the next request', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('services'), { method: 'GET' })
    // The other instance: same shared cache, its own memory. It empties the tags…
    for (const [key, entry] of next.store) {
      if (entry.tags.some(t => t === 'sb-ref:services' || t === 'sb-ref:~version')) next.store.delete(key)
    }
    // …and this instance notices on its next request (a request is far more than 250 ms of memo away).
    vi.advanceTimersByTime(300)
    await f(read('services'), { method: 'GET' })
    expect(db.reads()).toBe(2)
  })

  it('a write made while a page is rendering (revalidateTag refused) still stops this instance using its copy', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('services'), { method: 'GET' })
    next.refuseRevalidate = true
    await f(`${BASE}/services?id=eq.1`, { method: 'PATCH', body: '{}' })
    await f(read('services'), { method: 'GET' })
    await f(read('services'), { method: 'GET' })
    expect(db.reads()).toBe(3)
  })

  it('invalidateReference is there for a write made some other way', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true }, db.base)
    await f(read('workspaces'), { method: 'GET' })
    invalidateReference('workspaces')
    await f(read('workspaces'), { method: 'GET' })
    expect(db.reads()).toBe(2)
  })
})

describe('reference cache: invalidateAfterResponse (quick-create actions)', () => {
  const runAfter = () => { for (const cb of next.afterQueue.splice(0)) cb() }

  it('sends no revalidateTag while the action runs, so Next does not re-render the page into its answer', async () => {
    const db = fakeSupabase()
    const f = referenceFetch({ cacheReads: true, invalidateAfterResponse: true }, db.base)
    await f(`${BASE}/services`, { method: 'POST', body: '{}' })
    expect(next.revalidated).toEqual([])
    runAfter()
    expect(next.revalidated.map(r => r.tag)).toEqual(expect.arrayContaining(['sb-ref:services', 'sb-ref:~version']))
    for (const r of next.revalidated) expect(r.profile).toEqual({ expire: 0 })
  })

  it('this instance still never reads the old rows, before or after the shared cache is emptied', async () => {
    const db = fakeSupabase()
    const normal = referenceFetch({ cacheReads: true }, db.base)
    const quiet = referenceFetch({ cacheReads: true, invalidateAfterResponse: true }, db.base)
    const before = await json(await normal(read('services'), { method: 'GET' }))
    await quiet(`${BASE}/services`, { method: 'POST', body: '{}' })
    const during = await json(await normal(read('services'), { method: 'GET' }))
    expect(during).not.toBe(before)
    runAfter()
    vi.advanceTimersByTime(11_000)
    const later = await json(await normal(read('services'), { method: 'GET' }))
    expect(later).not.toBe(before)
  })

  it('outside a request (no after()) it empties at once, like a normal write', async () => {
    next.noRequest = true
    const db = fakeSupabase()
    await referenceFetch({ cacheReads: false, invalidateAfterResponse: true }, db.base)(`${BASE}/services`, { method: 'POST', body: '{}' })
    expect(next.revalidated.length).toBeGreaterThan(0)
  })
})

describe('the permission epoch', () => {
  it('stays the same while nothing is written', async () => {
    expect(await permissionEpoch()).toBe(await permissionEpoch())
  })

  it.each(['employees', 'designations', 'permissions', 'designation_permissions'])(
    'changes when %s is written', async table => {
      const db = fakeSupabase()
      const before = await permissionEpoch()
      vi.advanceTimersByTime(5)
      await referenceFetch({ cacheReads: false }, db.base)(`${BASE}/${table}?id=eq.1`, { method: 'PATCH', body: '{}' })
      const after = await permissionEpoch()
      expect(before).not.toBeNull()
      expect(after).not.toBe(before)
    })

  it('changes at once when another instance wrote (it is never taken from the quarter-second memo)', async () => {
    const before = await permissionEpoch()
    vi.advanceTimersByTime(5)
    for (const [key, entry] of next.store) if (entry.tags.includes('sb-ref:~version')) next.store.delete(key)
    expect(await permissionEpoch()).not.toBe(before)
  })

  it('is "cannot tell" (null) when a write could not announce itself — nothing remembered is trusted', async () => {
    next.refuseRevalidate = true
    invalidateReference('employees')
    expect(await permissionEpoch()).toBeNull()
  })
})
