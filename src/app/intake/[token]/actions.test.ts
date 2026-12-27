/**
 * The client's request page (the share link a client opens, no login).
 *
 * These run the actions against the REAL database client, with only the
 * network replaced by a small fake PostgREST that keeps rows in memory and
 * honours the filters it is sent. That matters here: a query builder is
 * "thenable", so awaiting one runs it. A helper that was `async` and returned
 * the builder handed every caller the finished answer instead of a query, and
 * `answer.eq(...)` threw. Every action on this page except sending a request
 * failed that way, and a scripted fake that is not thenable cannot see it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    /** Calls that fail, as "table.METHOD": task_requests.GET / .HEAD / .POST / .PATCH, request_revisions.POST. */
    fail: new Set<string>(),
    /** false = a database from before the checklist-kind migration. */
    hasKind: true,
    /** Work queued with after(): the email to the team. */
    queued: [] as (() => unknown)[],
    fetch: null as unknown as typeof fetch,
  }

  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

  /** What the database fills in when a row is created. */
  const created = (table: string, row: Row): Row => {
    const n = (state.tables[table]?.length ?? 0) + 1
    if (table === 'task_requests') return {
      id: `req-${n}`, ref_no: 79 + n, track_token: `track-${n}`, status: 'submitted', client_status: 'submitted',
      kind: 'request', priority_rank: null, created_at: new Date().toISOString(),
      ...row,
      // jsonb hands a saved object's keys back in its own order
      extra_links: ((row.extra_links as Row[] | undefined) || []).map(l => ({ url: l.url, label: l.label })),
    }
    if (table === 'request_revisions') return { id: `rev-${n}`, status: 'open', created_at: new Date().toISOString(), ...row }
    return { id: `${table}-${n}`, created_at: new Date().toISOString(), ...row }
  }

  state.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const table = url.pathname.split('/').pop() as string
    const method = (init.method || 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    if (state.fail.has(`${table}.${method}`)) return json({ code: 'XX000', message: 'timeout' }, 500)
    const rows = (state.tables[table] ??= [])

    const tests: ((r: Row) => boolean)[] = []
    for (const [col, raw] of url.searchParams) {
      if (['select', 'order', 'limit', 'columns'].includes(col)) continue
      const op = raw.slice(0, raw.indexOf('.'))
      const value = raw.slice(raw.indexOf('.') + 1)
      if (op === 'eq') tests.push(r => r[col] != null && String(r[col]) === value)
      else if (op === 'neq') tests.push(r => r[col] != null && String(r[col]) !== value)
      else if (op === 'gte') tests.push(r => r[col] != null && String(r[col]) >= value)
      else if (op === 'in') {
        const set = value.slice(1, -1).split(',').map(v => v.replace(/^"|"$/g, ''))
        tests.push(r => set.includes(String(r[col])))
      } else throw new Error(`fake PostgREST: filter not supported: ${col}=${raw}`)
    }
    const hit = () => rows.filter(r => tests.every(t => t(r)))
    const wantsRows = (headers.get('Prefer') || '').includes('return=representation')
    const oneObject = (headers.get('Accept') || '').includes('vnd.pgrst.object+json')
    const answer = (out: Row[], status = 200, extra: Record<string, string> = {}) => {
      if (!oneObject) return json(out, status, extra)
      return out.length === 1
        ? json(out[0], status, extra)
        : json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${out.length} rows` }, 406)
    }

    if (method === 'POST') {
      const body = JSON.parse(String(init.body))
      const made = (Array.isArray(body) ? body : [body]).map((b: Row) => created(table, b))
      rows.push(...made)
      return wantsRows ? answer(made, 201) : new Response(null, { status: 201 })
    }
    if (method === 'PATCH') {
      const changed = hit()
      for (const r of changed) Object.assign(r, JSON.parse(String(init.body)))
      return wantsRows ? answer(changed) : new Response(null, { status: 204 })
    }
    if (method === 'DELETE') {
      const gone = hit()
      state.tables[table] = rows.filter(r => !gone.includes(r))
      return wantsRows ? answer(gone) : new Response(null, { status: 204 })
    }

    let out = hit()
    const order = url.searchParams.get('order')
    if (order) {
      const [col, direction] = order.split('.')
      out = [...out].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (direction === 'desc' ? -1 : 1))
    }
    const total = out.length
    const limit = url.searchParams.get('limit')
    if (limit != null) out = out.slice(0, Number(limit))
    const range = { 'content-range': `${total ? `0-${total - 1}` : '*'}/${total}` }
    if (method === 'HEAD') return new Response(null, { status: 200, headers: range })
    return answer(out, 200, range)
  }) as typeof fetch

  return state
})

const notifyNewRequest = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('next/server', () => ({ after: (fn: () => unknown) => { db.queued.push(fn) } }))
vi.mock('@/lib/requests/notify', () => ({ notifyNewRequest }))
vi.mock('@/lib/supabase/server', () => ({ columnExists: async () => db.hasKind }))
vi.mock('@/lib/supabase/admin', async () => {
  const { createClient } = await vi.importActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js')
  const client = createClient('https://example.supabase.co', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (...args: Parameters<typeof fetch>) => db.fetch(...args) },
  })
  return { createAdminClient: () => client }
})

import {
  addRequestLink, cancelMyRequest, getExternalTimeline, getMyRequests, reorderMyRequests,
  submitIntakeRequest, submitRevisionRequest, updateRequestField, updateRequestRemarks,
} from './actions'

const TOKEN = 'a-share-link-token-of-32-chars-xx'
const START = Date.parse('2026-12-25T10:00:00Z')
const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)
const flyer = () => ({
  title: 'Friday offer flyer', description: '20 products, red theme', due_date: '2026-12-30',
  extra_links: [{ label: 'Price list', url: 'https://example.com/prices' }],
})

const requests = () => db.tables.task_requests
const revisions = () => db.tables.request_revisions
const activity = () => db.tables.request_activity
const request = (id: string) => requests().find(r => r.id === id) as Row

/** One client's page, with requests of its own, a checklist item of ours, and another client's request. */
function seed() {
  db.tables = {
    intake_links: [{
      id: 'link-1', token: TOKEN, type: 'client', client_id: 'client-1', agency_id: null,
      is_active: true, expires_at: null, client: { name: 'Corner Shop' }, agency: null,
    }],
    task_requests: [
      { id: 'own-open', ref_no: 11, client_id: 'client-1', kind: 'request', status: 'submitted', client_status: 'submitted', title: 'Menu board', remarks: null, extra_links: [], priority_rank: 1, created_at: '2026-12-20T08:00:00.000Z' },
      { id: 'own-delivered', ref_no: 12, client_id: 'client-1', kind: 'request', status: 'delivered', client_status: 'delivered', title: 'Eid poster', remarks: null, extra_links: [], priority_rank: null, created_at: '2026-12-21T08:00:00.000Z' },
      { id: 'own-started', ref_no: 13, client_id: 'client-1', kind: 'request', status: 'in_progress', client_status: 'in_progress', title: 'Rice offer', remarks: null, extra_links: [], priority_rank: 2, created_at: '2026-12-22T08:00:00.000Z' },
      { id: 'ours-checklist', ref_no: 14, client_id: 'client-1', kind: 'checklist', status: 'submitted', client_status: 'submitted', title: 'Set up Instagram account', remarks: null, extra_links: [], priority_rank: null, created_at: '2026-12-23T08:00:00.000Z' },
      { id: 'other-client', ref_no: 15, client_id: 'client-2', kind: 'request', status: 'submitted', client_status: 'submitted', title: 'Another shop\'s flyer', remarks: null, extra_links: [], priority_rank: 1, created_at: '2026-12-24T08:00:00.000Z' },
    ],
    request_revisions: [],
    request_activity: [],
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  seed()
  db.fail = new Set()
  db.hasKind = true
  db.queued = []
  vi.clearAllMocks()
})
afterEach(() => { vi.useRealTimers() })

describe('what a share link can see and change', () => {
  it('lists the client\'s own requests, newest first, and nothing else', async () => {
    const res = await getMyRequests(TOKEN)
    expect(res.ok).toBe(true)
    // Not our checklist item, and not the other client's request.
    expect(res.data?.rows.map(r => r.id)).toEqual(['own-started', 'own-delivered', 'own-open'])
  })

  it('lists them on a database from before the checklist-kind change too', async () => {
    db.hasKind = false
    for (const r of requests()) delete r.kind
    const res = await getMyRequests(TOKEN)
    // No kind to tell a checklist item by yet, so everything of this client's shows.
    expect(res.data?.rows.map(r => r.id)).toEqual(['ours-checklist', 'own-started', 'own-delivered', 'own-open'])
  })

  it('reads the saved queue position on the first load as well as on a refresh', async () => {
    const { EXTERNAL_REQUEST_COLS } = await import('@/lib/requests/external-cols')
    const { readFileSync } = await import('node:fs')
    expect(EXTERNAL_REQUEST_COLS.split(', ')).toContain('priority_rank')
    // The page had its own copy of the list, without the position.
    for (const file of ['page.tsx', 'actions.ts']) {
      const source = readFileSync(`${__dirname}/${file}`, 'utf8')
      expect(source).toContain(".select(EXTERNAL_REQUEST_COLS)")
      expect(source).not.toMatch(/const EXTERNAL_COLS\b/)
    }
  })

  it('refuses a link that is switched off, expired or unknown', async () => {
    expect(await getMyRequests('short')).toEqual({ ok: false, error: 'This link is no longer valid.' })
    db.tables.intake_links[0].is_active = false
    expect(await getMyRequests(TOKEN)).toEqual({ ok: false, error: 'This link is no longer valid.' })
    db.tables.intake_links[0].is_active = true
    db.tables.intake_links[0].expires_at = '2026-12-24T00:00:00.000Z'
    expect(await getMyRequests(TOKEN)).toEqual({ ok: false, error: 'This link is no longer valid.' })
  })

  it('adds a link to an own request and shows it on the timeline', async () => {
    expect(await addRequestLink(TOKEN, 'own-open', 'Price list', 'https://example.com/prices')).toEqual({ ok: true })
    expect(request('own-open').extra_links).toEqual([{ label: 'Price list', url: 'https://example.com/prices' }])
    const timeline = await getExternalTimeline(TOKEN, 'own-open')
    expect(timeline.data?.rows).toEqual([expect.objectContaining({ action: 'link_added', actor_label: 'Corner Shop' })])
  })

  it('saves remarks and an edited title on an own request', async () => {
    expect(await updateRequestRemarks(TOKEN, 'own-open', '  Use the new logo  ')).toEqual({ ok: true })
    expect(request('own-open').remarks).toBe('Use the new logo')
    expect(await updateRequestField(TOKEN, 'own-open', 'title', 'Menu board, two sizes')).toEqual({ ok: true })
    expect(request('own-open').title).toBe('Menu board, two sizes')
    expect(activity().map(a => (a.detail as Row).field)).toEqual(['remarks', 'title'])
  })

  it('reorders the client\'s open requests and leaves everyone else\'s where they were', async () => {
    expect(await reorderMyRequests(TOKEN, ['own-started', 'other-client', 'ours-checklist', 'own-open'])).toEqual({ ok: true })
    expect(request('own-started').priority_rank).toBe(1)
    expect(request('own-open').priority_rank).toBe(2)
    expect(request('other-client').priority_rank).toBe(1)
    expect(request('ours-checklist').priority_rank).toBeNull()
  })

  it('says so when the new order could not be saved', async () => {
    db.fail.add('task_requests.PATCH')
    expect(await reorderMyRequests(TOKEN, ['own-started', 'own-open'])).toEqual({ ok: false, error: 'Could not save the new order. Please try again.' })
    expect(activity()).toEqual([])
  })

  it('cancels a request nobody has started, and not one in progress', async () => {
    expect(await cancelMyRequest(TOKEN, 'own-open')).toEqual({ ok: true })
    expect(request('own-open')).toMatchObject({ status: 'cancelled', client_status: 'cancelled', priority_rank: null })
    expect((await cancelMyRequest(TOKEN, 'own-started')).ok).toBe(false)
    expect(request('own-started').status).toBe('in_progress')
  })

  it.each(['other-client', 'ours-checklist'])('touches nothing on %s', async id => {
    const before = JSON.stringify(request(id))
    const notFound = { ok: false, error: 'Not found.' }
    expect(await getExternalTimeline(TOKEN, id)).toEqual(notFound)
    expect(await addRequestLink(TOKEN, id, 'x', 'https://example.com/x')).toEqual(notFound)
    expect(await updateRequestRemarks(TOKEN, id, 'x')).toEqual(notFound)
    expect(await updateRequestField(TOKEN, id, 'title', 'x')).toEqual(notFound)
    expect(await submitRevisionRequest(TOKEN, id, 'x')).toEqual(notFound)
    expect(await cancelMyRequest(TOKEN, id)).toEqual(notFound)
    expect(JSON.stringify(request(id))).toBe(before)
    expect(revisions()).toEqual([])
    expect(activity()).toEqual([])
  })
})

describe('sending a request', () => {
  it('files it at the end of the client\'s queue, logs it and queues the email to the team', async () => {
    const res = await submitIntakeRequest(TOKEN, flyer())
    expect(res).toEqual({ ok: true, data: { ref: 'REQ-0085', trackToken: 'track-6' } })
    // Two open requests of this client already (the checklist item and the other client's do not count).
    expect(request('req-6')).toMatchObject({ link_id: 'link-1', client_id: 'client-1', source: 'client', priority_rank: 3, due_date: '2026-12-30' })
    expect(activity()).toEqual([expect.objectContaining({ request_id: 'req-6', action: 'submitted', visibility: 'client' })])
    expect(db.queued).toHaveLength(1)
  })

  it('answers a request that is sent again with the one already filed', async () => {
    const first = await submitIntakeRequest(TOKEN, flyer())
    later(30)
    // Filed again before: two cards in the inbox and two emails for one ask.
    expect(await submitIntakeRequest(TOKEN, flyer())).toEqual(first)
    expect(requests()).toHaveLength(6)
    expect(activity()).toHaveLength(1)
    expect(db.queued).toHaveLength(1)
  })

  it('files a second request when anything was changed before sending again', async () => {
    await submitIntakeRequest(TOKEN, flyer())
    later(30)
    expect((await submitIntakeRequest(TOKEN, { ...flyer(), description: '25 products, red theme' })).data?.ref).toBe('REQ-0086')
    later(30)
    expect((await submitIntakeRequest(TOKEN, { ...flyer(), extra_links: [] })).data?.ref).toBe('REQ-0087')
    expect(db.queued).toHaveLength(3)
  })

  it('files the same words again once two minutes have passed', async () => {
    await submitIntakeRequest(TOKEN, flyer())
    later(121)
    expect((await submitIntakeRequest(TOKEN, flyer())).data?.ref).toBe('REQ-0086')
  })

  it('does not take another link\'s request, or one the client has cancelled since, for a repeat', async () => {
    await submitIntakeRequest(TOKEN, flyer())
    db.tables.intake_links[0] = { ...db.tables.intake_links[0], id: 'link-2', client_id: 'client-2', client: { name: 'Another Shop' } }
    expect((await submitIntakeRequest(TOKEN, flyer())).data?.ref).toBe('REQ-0086')
    request('req-7').status = 'cancelled'
    expect((await submitIntakeRequest(TOKEN, flyer())).data?.ref).toBe('REQ-0087')
  })

  it('still files the request when the look for a repeat fails', async () => {
    db.fail.add('task_requests.GET')
    expect((await submitIntakeRequest(TOKEN, flyer())).ok).toBe(true)
    expect(requests()).toHaveLength(6)
  })

  it('says so when the request cannot be saved, and sends nothing', async () => {
    db.fail.add('task_requests.POST')
    expect(await submitIntakeRequest(TOKEN, flyer())).toEqual({ ok: false, error: 'Could not submit the request. Please try again.' })
    expect(activity()).toEqual([])
    expect(db.queued).toHaveLength(0)
  })
})

describe('asking for a revision', () => {
  const notSent = { ok: false, error: 'Could not send your revision request. Please try again.' }

  it('saves the note and moves the request to "revision requested"', async () => {
    expect(await submitRevisionRequest(TOKEN, 'own-delivered', '  Make the logo bigger  ', 'https://example.com/ref')).toEqual({ ok: true })
    expect(revisions()).toEqual([expect.objectContaining({ request_id: 'own-delivered', requested_by_type: 'client', note: 'Make the logo bigger', link: 'https://example.com/ref' })])
    expect(request('own-delivered')).toMatchObject({ status: 'revision_requested', client_status: 'revision_requested' })
    expect(activity()).toEqual([expect.objectContaining({ action: 'revision_requested', detail: { message: 'Make the logo bigger' } })])
  })

  it('says so when the note cannot be saved, and leaves the request as it was', async () => {
    db.fail.add('request_revisions.POST')
    // Moved the request and answered "sent" before, with the note lost.
    expect(await submitRevisionRequest(TOKEN, 'own-delivered', 'Make the logo bigger')).toEqual(notSent)
    expect(request('own-delivered').status).toBe('delivered')
    expect(activity()).toEqual([])
  })

  it('says so when the request cannot be moved, and takes the note back', async () => {
    db.fail.add('task_requests.PATCH')
    // Answered "sent" before, for a revision nobody on the team would ever see.
    expect(await submitRevisionRequest(TOKEN, 'own-delivered', 'Make the logo bigger')).toEqual(notSent)
    expect(revisions()).toEqual([])
    expect(request('own-delivered').status).toBe('delivered')
    expect(activity()).toEqual([])
    // The next try then leaves one revision, not two.
    db.fail.clear()
    expect(await submitRevisionRequest(TOKEN, 'own-delivered', 'Make the logo bigger')).toEqual({ ok: true })
    expect(revisions()).toHaveLength(1)
  })

  it('refuses an empty note', async () => {
    expect(await submitRevisionRequest(TOKEN, 'own-delivered', '   ')).toEqual({ ok: false, error: 'Describe the revision you need.' })
    expect(revisions()).toEqual([])
  })
})
