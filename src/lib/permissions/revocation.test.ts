/**
 * A removed permission or an archived employee takes effect on the NEXT
 * request — with the reference cache on.
 *
 * Everything real runs: loadCurrentUser, supabase-js, and the wrapped fetch
 * from lib/supabase/reference-cache. Only the network is faked (a tiny
 * PostgREST that keeps two tables in memory) and Next's data cache (a Map
 * emptied by tag, shared by "every instance").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

const next = vi.hoisted(() => ({ store: new Map<string, { value: unknown; tags: string[] }>() }))
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[], opts?: { tags?: string[] }) => async () => {
    const key = JSON.stringify(keyParts)
    const hit = next.store.get(key)
    if (hit) return hit.value
    const value = await fn()
    next.store.set(key, { value, tags: opts?.tags ?? [] })
    return value
  },
  revalidateTag: (tag: string) => { for (const [k, e] of next.store) if (e.tags.includes(tag)) next.store.delete(k) },
  revalidatePath: () => {},
}))
vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), cache: <T,>(fn: T) => fn }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

// ── The fake database ───────────────────────────────────────────────────────
const AUTH = 'auth-1'
const db = {
  employee: { id: 'emp-1', auth_id: AUTH, cqid: 'CQID007', email: '', is_archived: false, date_of_birth: null, avatar_url: null, designation_id: 'des-1' },
  designations: { 'des-1': { id: 'des-1', name: 'Designer', is_admin: false }, 'des-2': { id: 'des-2', name: 'Intern', is_admin: false } } as Record<string, { id: string; name: string; is_admin: boolean }>,
  grants: [
    { designation_id: 'des-1', allowed: true, key: 'tasks.delete' },
    { designation_id: 'des-1', allowed: true, key: 'chat.access' },
    { designation_id: 'des-2', allowed: true, key: 'chat.access' },
  ],
  requests: [] as string[],
}

const fakePostgrest: typeof fetch = async (input, init) => {
  const url = new URL(String(input))
  const method = (init?.method ?? 'GET').toUpperCase()
  const table = url.pathname.split('/').pop()!
  db.requests.push(`${method} ${table}`)
  const eq = (col: string) => url.searchParams.get(col)?.replace(/^eq\./, '')
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  if (method === 'GET' && table === 'employees') {
    const e = db.employee
    return json(eq('auth_id') === e.auth_id || eq('id') === e.id ? [{ ...e, designation: db.designations[e.designation_id] }] : [])
  }
  if (method === 'GET' && table === 'designation_permissions') {
    return json(db.grants.filter(g => g.designation_id === eq('designation_id') && g.allowed).map(g => ({ allowed: true, permission: { key: g.key } })))
  }
  if (method === 'PATCH' && table === 'designation_permissions') {
    const patch = JSON.parse(String(init?.body))
    for (const g of db.grants) if (g.designation_id === eq('designation_id') && g.key === eq('key')) Object.assign(g, patch)
    return new Response(null, { status: 204 })
  }
  if (method === 'PATCH' && table === 'employees') {
    Object.assign(db.employee, JSON.parse(String(init?.body)))
    return new Response(null, { status: 204 })
  }
  return json([])
}

vi.mock('@/lib/supabase/server', async () => {
  const { referenceFetch } = await import('@/lib/supabase/reference-cache')
  return {
    createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: AUTH } } }) } }),
    // The same wrapper the real service-role client is built with.
    createAdminClient: () => createSupabaseClient('https://x.supabase.co', 'service-role', {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: referenceFetch({ cacheReads: true }, fakePostgrest) },
    }),
  }
})

import { loadCurrentUser, hasPermission, invalidateUserCache } from './check'
import { createAdminClient } from '@/lib/supabase/server'
import { resetReferenceMemory } from '@/lib/supabase/reference-cache'

const checks = () => db.requests.filter(r => r === 'GET employees' || r === 'GET designation_permissions').length

beforeEach(() => {
  db.employee.is_archived = false
  db.employee.designation_id = 'des-1'
  db.grants.forEach(g => { g.allowed = true })
  db.requests.length = 0
  next.store.clear()
  resetReferenceMemory()
  invalidateUserCache()
  vi.stubEnv('SUPABASE_REFERENCE_CACHE', '')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

describe('permissions with the reference cache on', () => {
  it('reads who you are and what you may do from the database, not from the reference cache', async () => {
    const me = await loadCurrentUser()
    expect(me?.cqid).toBe('CQID007')
    expect(hasPermission(me, 'tasks.delete')).toBe(true)
    expect(db.requests).toContain('GET employees')
    expect(db.requests).toContain('GET designation_permissions')
  })

  it('remembers the answer between requests while nothing changes (as before)', async () => {
    await loadCurrentUser()
    const after = checks()
    await loadCurrentUser()
    await loadCurrentUser()
    expect(checks()).toBe(after)
  })

  it('a removed permission is gone on the very next request', async () => {
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(true)
    // An admin unticks the permission (Settings → Designations): a write through the server's client.
    const { error } = await createAdminClient().from('designation_permissions')
      .update({ allowed: false }).eq('designation_id', 'des-1').eq('key', 'tasks.delete')
    expect(error).toBeNull()
    const me = await loadCurrentUser()
    expect(hasPermission(me, 'tasks.delete')).toBe(false)
    expect(hasPermission(me, 'chat.access')).toBe(true)
  })

  it('an archived employee is archived on the very next request', async () => {
    expect((await loadCurrentUser())?.isArchived).toBe(false)
    await createAdminClient().from('employees').update({ is_archived: true }).eq('id', 'emp-1')
    expect((await loadCurrentUser())?.isArchived).toBe(true)
  })

  it('a move to a lesser designation takes effect on the very next request', async () => {
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(true)
    await createAdminClient().from('employees').update({ designation_id: 'des-2' }).eq('id', 'emp-1')
    const me = await loadCurrentUser()
    expect(me?.designationName).toBe('Intern')
    expect(hasPermission(me, 'tasks.delete')).toBe(false)
  })

  it('a change made on ANOTHER server instance takes effect here on the next request', async () => {
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(true)
    // The other instance wrote to the database and emptied the shared tags;
    // this instance's own memory was never told.
    db.grants.find(g => g.key === 'tasks.delete')!.allowed = false
    for (const [k, e] of next.store) if (e.tags.includes('sb-ref:~version')) next.store.delete(k)
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(false)
  })

  it('a change made straight in the database (no app involved) is picked up within 30 seconds, as before', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'))
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(true)
    db.grants.find(g => g.key === 'tasks.delete')!.allowed = false
    db.employee.is_archived = true
    vi.advanceTimersByTime(30_001)
    const me = await loadCurrentUser()
    expect(hasPermission(me, 'tasks.delete')).toBe(false)
    expect(me?.isArchived).toBe(true)
  })

  it('granting never arrives early from a stale copy either: the next request reads the new grant', async () => {
    db.grants.find(g => g.key === 'tasks.delete')!.allowed = false
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(false)
    await createAdminClient().from('designation_permissions')
      .update({ allowed: true }).eq('designation_id', 'des-1').eq('key', 'tasks.delete')
    expect(hasPermission(await loadCurrentUser(), 'tasks.delete')).toBe(true)
  })
})
