/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  admin: null as any, notifyAdmins: vi.fn(async () => {}), createNotification: vi.fn(async () => {}),
  logActivity: vi.fn(async () => {}), revalidatePath: vi.fn(), afterTasks: [] as (() => unknown)[],
}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => mocks.admin }))
vi.mock('@/lib/notifications/create', () => ({ notifyAdmins: mocks.notifyAdmins, createNotification: mocks.createNotification }))
vi.mock('@/lib/activity/log', () => ({ logActivity: mocks.logActivity }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('next/server', () => ({ after: (task: () => unknown) => { mocks.afterTasks.push(task) } }))

import { addPreviewComment } from './actions'
import { hashPreviewToken } from '@/lib/design-previews/token'
import { COMMENTS_PER_VERSION_MAX, COMMENT_MAX_PER_WINDOW, TOO_MANY_COMMENTS, VERSION_FULL } from '@/lib/design-previews/comments'

const ID = '11111111-1111-4111-8111-111111111111'
const CLIENT = '99999999-9999-4999-8999-999999999999'
let made = 0
/** A fresh link per test: the attempt limiter is per link and lives for the whole file. */
const newToken = () => `website-redesign-${[...String(++made)].map(d => '23456789bc'[Number(d)]).join('').padStart(20, 'z')}`

/** In-memory tables with the query-builder calls the action makes, and the table's own rule about numbers. */
function fakeAdmin(seed: { previews: any[]; comments?: any[]; missing?: boolean; failInsert?: boolean }) {
  const db: Record<string, any[]> = {
    design_previews: seed.previews, design_preview_comments: seed.comments ?? [],
    design_preview_versions: [{ preview_id: ID, version: 2, uploaded_by: 'emp-2' }], clients: [{ id: CLIENT, name: 'Sea Star' }],
  }
  const state = { collideOnce: false, inserts: 0 }
  const from = (table: string) => {
    const filters: ((r: any) => boolean)[] = []
    let op: 'select' | 'insert' = 'select'
    let payload: any = null
    let head = false
    let sort: { col: string; asc: boolean } | null = null
    let max = Infinity
    const q: any = {
      select: (_cols?: string, opts?: { head?: boolean }) => { head = !!opts?.head; return q },
      eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q },
      gte: (c: string, v: any) => { filters.push(r => r[c] >= v); return q },
      lt: (c: string, v: any) => { filters.push(r => r[c] < v); return q },
      order: (col: string, opts?: { ascending?: boolean }) => { sort = { col, asc: opts?.ascending !== false }; return q },
      limit: (n: number) => { max = n; return q },
      insert: (row: any) => { op = 'insert'; payload = row; return q },
      run: () => {
        if (table === 'design_preview_comments' && seed.missing) {
          return { data: null, count: null, error: { code: 'PGRST205', message: "Could not find the table 'public.design_preview_comments' in the schema cache" } }
        }
        if (op === 'insert') {
          state.inserts++
          if (seed.failInsert) return { data: null, error: { code: '23514', message: 'violates check constraint' } }
          const taken = db[table].some(r => r.preview_id === payload.preview_id && r.version === payload.version && r.number === payload.number)
          if (taken || state.collideOnce) { state.collideOnce = false; return { data: null, error: { code: '23505', message: 'duplicate key' } } }
          const row = { id: `c-${db[table].length + 1}`, created_at: new Date().toISOString(), resolved_at: null, ...payload }
          db[table].push(row)
          return { data: [row], error: null }
        }
        let rows = db[table].filter(r => filters.every(f => f(r)))
        if (sort) { const { col, asc } = sort; rows = [...rows].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1)) }
        const count = rows.length
        return { data: head ? null : rows.slice(0, max), count, error: null }
      },
      single: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: r.error } },
      maybeSingle: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: r.error } },
      then: (res: any, rej: any) => Promise.resolve(q.run()).then(res, rej),
    }
    return q
  }
  return { admin: { from }, db, state }
}

const previewRow = (token: string, over: Record<string, unknown> = {}) => ({
  id: ID, client_id: CLIENT, title: 'Website redesign', kind: 'website', default_device: 'desktop', status: 'shared',
  current_version: 2, expires_at: null, revoked_at: null, token_hash: hashPreviewToken(token), created_by: 'emp-1', ...over,
})

function setup(over: Record<string, unknown> = {}, extra: { comments?: any[]; missing?: boolean; failInsert?: boolean } = {}) {
  const token = newToken()
  const fake = fakeAdmin({ previews: [previewRow(token, over)], ...extra })
  mocks.admin = fake.admin
  return { token, db: fake.db, state: fake.state }
}
const runAfter = async () => { for (const task of mocks.afterTasks.splice(0)) await task() }
const pin = { page: 'index.html', x: 0.4, y: 812.6, width: 1280, anchor: '#hero>h1:nth-child(1)', ax: 0.5, ay: 0.5, near: '  Fresh from\nthe sea ' }
const say = (token: string, over: Record<string, unknown> = {}) => addPreviewComment({ token, version: 2, name: 'Anita', body: 'Make this bigger.', pin, ...over })
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const stored = (n: number, over: Record<string, unknown> = {}) => ({ id: `old-${n}`, preview_id: ID, version: 2, number: n, author_name: 'A', body: 'b', created_at: ago(3 * 3600_000), resolved_at: null, ...over })

beforeEach(() => { vi.clearAllMocks(); mocks.afterTasks.length = 0 })

describe('addPreviewComment: a comment with its place on the design', () => {
  it('stores it as number 1 and hands back what the viewer shows', async () => {
    const { token, db } = setup()
    const res = await say(token)
    expect(res).toMatchObject({
      ok: true,
      data: { n: 1, name: 'Anita', body: 'Make this bigger.', done: false, pin: { page: 'index.html', x: 0.4, y: 813, width: 1280, anchor: '#hero>h1:nth-child(1)', ax: 0.5, ay: 0.5 } },
    })
    expect(db.design_preview_comments).toHaveLength(1)
    expect(db.design_preview_comments[0]).toMatchObject({
      preview_id: ID, version: 2, number: 1, author_name: 'Anita', body: 'Make this bigger.',
      page: 'index.html', frame_width: 1280, pin_x: 0.4, pin_y: 813, anchor: '#hero>h1:nth-child(1)', anchor_x: 0.5, anchor_y: 0.5, near_text: 'Fresh from the sea',
    })
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/clients/${CLIENT}`)
  })

  it('hands back no id of any kind', async () => {
    const { token } = setup()
    const res = await say(token)
    expect(JSON.stringify(res)).not.toMatch(new RegExp(`${ID}|${CLIENT}|c-1|emp-`))
  })

  it('stores a comment about the whole design with every "where" column empty', async () => {
    const { token, db } = setup()
    expect(await say(token, { pin: null })).toMatchObject({ ok: true, data: { n: 1, pin: null } })
    expect(db.design_preview_comments[0]).toMatchObject({
      page: null, frame_width: null, pin_x: null, pin_y: null, anchor: null, anchor_x: null, anchor_y: null, near_text: null,
    })
  })

  it('numbers comments within the version, after the highest already there', async () => {
    const { token } = setup({}, { comments: [stored(1), stored(2), stored(7), stored(9, { version: 1 }), stored(30, { preview_id: 'another' })] })
    expect(await say(token)).toMatchObject({ ok: true, data: { n: 8 } })
    expect(await say(token)).toMatchObject({ ok: true, data: { n: 9 } })
  })

  it('takes the next number when two comments reach for the same one', async () => {
    const { token, db, state } = setup({}, { comments: [stored(1)] })
    state.collideOnce = true
    expect(await say(token)).toMatchObject({ ok: true, data: { n: 3 } })
    expect(db.design_preview_comments.map(r => r.number)).toEqual([1, 3])
    expect(state.inserts).toBe(2)
  })

  it('gives up cleanly when the number can never be had', async () => {
    const { token, db } = setup({}, { failInsert: true })
    expect(await say(token)).toEqual({ ok: false, error: 'This could not be saved right now. Please try again shortly.' })
    expect(db.design_preview_comments).toHaveLength(0)
  })
})

describe('addPreviewComment: the link is the only credential, checked every time', () => {
  it.each([
    ['revoked', { revoked_at: '2026-12-01T00:00:00Z' }],
    ['expired', { expires_at: '2000-01-01T00:00:00Z' }],
    ['with nothing uploaded yet', { current_version: 0 }],
  ])('refuses a link that is %s, and writes nothing', async (_label, over) => {
    const { token, db } = setup(over)
    expect(await say(token, { version: 1 })).toEqual({ ok: false, error: 'This link is no longer active. Ask your Cirqle contact for a new one.' })
    expect(db.design_preview_comments).toHaveLength(0)
    expect(mocks.afterTasks).toHaveLength(0)
  })

  it('refuses a token that matches nothing', async () => {
    const { db } = setup()
    expect(await say(newToken())).toMatchObject({ ok: false, error: expect.stringMatching(/no longer active/) })
    expect(db.design_preview_comments).toHaveLength(0)
  })

  it('refuses a comment about a version the link no longer shows', async () => {
    const { token, db } = setup()
    expect(await say(token, { version: 1 })).toEqual({
      ok: false, stale: true, error: 'A newer version of this design is ready. Reload to see it, then add your comment.',
    })
    expect(db.design_preview_comments).toHaveLength(0)
  })

  it('writes to the design the token opens, whatever else the browser sends', async () => {
    const { token, db } = setup()
    await addPreviewComment({
      token, version: 2, name: 'Anita', body: 'x', pin: null,
      preview_id: 'another', previewId: 'another', client_id: 'x', number: 99, resolved_at: '2026-01-01', resolved_by: 'emp-9', id: 'forged',
    })
    expect(db.design_preview_comments[0]).toMatchObject({ preview_id: ID, version: 2, number: 1, resolved_at: null })
    expect(db.design_preview_comments[0].id).not.toBe('forged')
    expect(db.design_preview_comments[0].resolved_by).toBeUndefined()
  })
})

describe('addPreviewComment: nothing is read or written for bad input', () => {
  it.each([
    ['no name', { name: ' ' }, 'Please enter your name.'],
    ['no words', { body: '   ' }, 'Please write your comment.'],
    ['a pin on a page outside the design', { pin: { ...pin, page: '../../etc/passwd.html' } }, 'That could not be sent. Reload the page and try again.'],
    ['an anchor that is some other selector', { pin: { ...pin, anchor: 'a[href^="https://bank"]' } }, 'That could not be sent. Reload the page and try again.'],
    ['a spot off the page', { pin: { ...pin, x: 3 } }, 'That could not be sent. Reload the page and try again.'],
  ])('refuses %s', async (_label, over, error) => {
    const { token, db } = setup()
    const from = vi.spyOn(mocks.admin, 'from')
    expect(await say(token, over)).toEqual({ ok: false, error })
    expect(from).not.toHaveBeenCalled()
    expect(db.design_preview_comments).toHaveLength(0)
  })

  it('refuses a malformed token before any lookup', async () => {
    setup()
    const from = vi.spyOn(mocks.admin, 'from')
    for (const token of ['', 'short', '../x', 'A'.repeat(64), 'design-k7q2m9xvt4bdrzbh8pwa']) {
      expect(await say(token)).toEqual({ ok: false, error: 'This link is not valid.' })
    }
    expect(from).not.toHaveBeenCalled()
  })
})

describe('addPreviewComment: limits', () => {
  it('stops a link that has recorded too many comments in ten minutes', async () => {
    const recent = Array.from({ length: COMMENT_MAX_PER_WINDOW }, (_, i) => stored(i + 1, { created_at: ago(60_000), version: 1 }))
    const { token, db } = setup({}, { comments: recent })
    expect(await say(token)).toEqual({ ok: false, error: TOO_MANY_COMMENTS })
    expect(db.design_preview_comments).toHaveLength(COMMENT_MAX_PER_WINDOW)
  })

  it('does not count comments from before the window', async () => {
    const old = Array.from({ length: COMMENT_MAX_PER_WINDOW }, (_, i) => stored(i + 1, { created_at: ago(11 * 60_000) }))
    const { token } = setup({}, { comments: old })
    expect(await say(token)).toMatchObject({ ok: true, data: { n: COMMENT_MAX_PER_WINDOW + 1 } })
  })

  it('stops at the most one version may hold', async () => {
    const full = Array.from({ length: COMMENTS_PER_VERSION_MAX }, (_, i) => stored(i + 1))
    const { token, db } = setup({}, { comments: full })
    expect(await say(token)).toEqual({ ok: false, error: VERSION_FULL })
    expect(db.design_preview_comments).toHaveLength(COMMENTS_PER_VERSION_MAX)
  })

  it('stops a script hammering one link before it reaches the database', async () => {
    const { token } = setup({}, { failInsert: true })
    for (let i = 0; i < 60; i++) await say(token)
    const from = vi.spyOn(mocks.admin, 'from')
    expect(await say(token)).toEqual({ ok: false, error: TOO_MANY_COMMENTS })
    expect(from).not.toHaveBeenCalled()
  })

  it('says comments are off, in plain words, until the table exists', async () => {
    const { token } = setup({}, { missing: true })
    expect(await say(token)).toEqual({ ok: false, error: 'Comments are not switched on for this design yet. Please send your feedback with "Request changes".' })
  })
})

describe('addPreviewComment: telling staff', () => {
  it('tells every admin and the two people involved about the first comment of a visit', async () => {
    const { token, db } = setup()
    await say(token, { body: 'Make this\nbigger.' })
    expect(mocks.notifyAdmins).not.toHaveBeenCalled()   // only after the answer has gone back
    await runAfter()
    const id = db.design_preview_comments[0].id
    const content = {
      type: 'design_preview_feedback', title: 'New comment · Sea Star', message: 'Website redesign · Version 2 · Anita: Make this bigger.',
      link: `/dashboard/clients/${CLIENT}#design-previews`, sourceKey: `design_preview_comment:${id}`,
    }
    expect(mocks.notifyAdmins).toHaveBeenCalledExactlyOnceWith(content)
    expect(mocks.createNotification.mock.calls.map(c => (c as any[])[0])).toEqual([{ ...content, employeeId: 'emp-1' }, { ...content, employeeId: 'emp-2' }])
    expect(mocks.logActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      actorId: null, clientId: CLIENT, action: 'design_preview_commented',
      detail: { preview_id: ID, title: 'Website redesign', version: 2, by: 'Anita', via: 'share_link' },
    }))
  })

  it('says nothing more for the comments that follow within half an hour', async () => {
    const { token } = setup()
    await say(token); await runAfter()
    await new Promise(r => setTimeout(r, 5))
    await say(token, { body: 'And this.' }); await runAfter()
    await new Promise(r => setTimeout(r, 5))
    await say(token, { body: 'And that.', pin: null }); await runAfter()
    expect(mocks.notifyAdmins).toHaveBeenCalledTimes(1)
    expect(mocks.logActivity).toHaveBeenCalledTimes(1)
  })

  it('speaks up again after a quiet half hour', async () => {
    const { token } = setup({}, { comments: [stored(1, { created_at: ago(31 * 60_000) })] })
    await say(token); await runAfter()
    expect(mocks.notifyAdmins).toHaveBeenCalledTimes(1)
  })

  it('keeps the comment when telling staff fails', async () => {
    const { token, db } = setup()
    mocks.notifyAdmins.mockRejectedValueOnce(new Error('push is down'))
    expect((await say(token)).ok).toBe(true)
    await expect(runAfter()).resolves.toBeUndefined()
    expect(db.design_preview_comments).toHaveLength(1)
  })
})
