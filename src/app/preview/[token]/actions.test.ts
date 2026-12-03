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

import { submitPreviewFeedback } from './actions'
import { hashPreviewToken } from '@/lib/design-previews/token'
import { FEEDBACK_MAX_PER_WINDOW } from '@/lib/design-previews/feedback'

const ID = '11111111-1111-4111-8111-111111111111'
const CLIENT = '99999999-9999-4999-8999-999999999999'
let n = 0
/** A fresh token per test: the attempt limiter is per link and lives for the whole file. */
const newToken = () => (++n).toString(16).padStart(64, 'a')

/** In-memory tables with the few query-builder calls the action makes. */
function fakeAdmin(seed: { previews: any[]; feedback?: any[]; versions?: any[] }) {
  const db: Record<string, any[]> = {
    design_previews: seed.previews, design_preview_feedback: seed.feedback ?? [], design_preview_versions: seed.versions ?? [],
    clients: [{ id: CLIENT, name: 'Sea Star' }],
  }
  const from = (table: string) => {
    const filters: ((r: any) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: any = null
    let head = false
    const q: any = {
      select: (_cols?: string, opts?: { head?: boolean }) => { head = !!opts?.head; return q },
      eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q },
      gte: (c: string, v: any) => { filters.push(r => r[c] >= v); return q },
      order: () => q, limit: () => q,
      insert: (row: any) => { op = 'insert'; payload = row; return q },
      update: (row: any) => { op = 'update'; payload = row; return q },
      run: () => {
        const hit = () => db[table].filter(r => filters.every(f => f(r)))
        if (op === 'insert') {
          const row = { id: `fb-${db[table].length + 1}`, created_at: new Date().toISOString(), ...payload }
          db[table].push(row); return { data: [row], error: null }
        }
        if (op === 'update') { const rows = hit(); rows.forEach(r => Object.assign(r, payload)); return { data: rows, error: null } }
        const rows = hit()
        return { data: head ? null : rows, count: rows.length, error: null }
      },
      single: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: null } },
      maybeSingle: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: null } },
      then: (res: any, rej: any) => Promise.resolve(q.run()).then(res, rej),
    }
    return q
  }
  return { admin: { from }, db }
}

const previewRow = (token: string, over: Record<string, unknown> = {}) => ({
  id: ID, client_id: CLIENT, title: 'Website redesign', kind: 'website', default_device: 'desktop', status: 'shared',
  current_version: 2, expires_at: null, revoked_at: null, token_hash: hashPreviewToken(token), created_by: 'emp-1', ...over,
})

function setup(over: Record<string, unknown> = {}, feedback: any[] = []) {
  const token = newToken()
  const fake = fakeAdmin({ previews: [previewRow(token, over)], feedback, versions: [{ preview_id: ID, version: 2, uploaded_by: 'emp-2' }] })
  mocks.admin = fake.admin
  return { token, db: fake.db }
}
const runAfter = async () => { for (const task of mocks.afterTasks.splice(0)) await task() }

beforeEach(() => { vi.clearAllMocks(); mocks.afterTasks.length = 0 })

describe('validation: nothing is read or written for bad input', () => {
  it.each([
    ['no name', { decision: 'approved', name: '' }, 'Please enter your name.'],
    ['changes with no note', { decision: 'changes_requested', name: 'Anil', note: ' ' }, 'Please say what you would like changed.'],
    ['an unknown decision', { decision: 'shared', name: 'Anil' }, 'That could not be sent. Reload the page and try again.'],
  ])('refuses %s', async (_label, input, message) => {
    const { token, db } = setup()
    const from = vi.spyOn(mocks.admin, 'from')
    const res = await submitPreviewFeedback({ token, version: 2, ...input })
    expect(res).toEqual({ ok: false, error: message })
    expect(from).not.toHaveBeenCalled()
    expect(db.design_preview_feedback).toHaveLength(0)
  })

  it('refuses a malformed token without looking anything up', async () => {
    setup()
    const from = vi.spyOn(mocks.admin, 'from')
    expect(await submitPreviewFeedback({ token: '../../x', version: 2, decision: 'approved', name: 'Anil' }))
      .toEqual({ ok: false, error: 'This link is not valid.' })
    expect(from).not.toHaveBeenCalled()
  })
})

describe('the token is re-checked on every call', () => {
  it('refuses a token that matches no preview', async () => {
    const { db } = setup()
    const res = await submitPreviewFeedback({ token: newToken(), version: 2, decision: 'approved', name: 'Anil' })
    expect(res.ok).toBe(false)
    expect(db.design_preview_feedback).toHaveLength(0)
  })

  it.each([
    ['revoked', { revoked_at: '2026-12-01T00:00:00Z' }],
    ['expired', { expires_at: '2000-01-01T00:00:00Z' }],
    ['with nothing uploaded', { current_version: 0 }],
  ])('refuses a link that is %s', async (_label, over) => {
    const { token, db } = setup(over)
    const res = await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/no longer active/) })
    expect(db.design_preview_feedback).toHaveLength(0)
    expect(db.design_previews[0].status).toBe('shared')
  })
})

describe('recording a decision', () => {
  it('stores the approval against the version on screen and marks the preview approved', async () => {
    const { token, db } = setup()
    const res = await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: ' Anil  Kumar ', note: '' })
    expect(res).toMatchObject({ ok: true, data: { decision: 'approved', name: 'Anil Kumar', note: null, version: 2 } })
    expect(db.design_preview_feedback).toEqual([expect.objectContaining({ preview_id: ID, version: 2, decision: 'approved', client_name: 'Anil Kumar', note: null })])
    expect(db.design_previews[0].status).toBe('approved')
  })

  it('stores a change request with its note', async () => {
    const { token, db } = setup()
    const res = await submitPreviewFeedback({ token, version: 2, decision: 'changes_requested', name: 'Anil', note: ' Make the logo bigger ' })
    expect(res.ok).toBe(true)
    expect(db.design_preview_feedback[0]).toMatchObject({ decision: 'changes_requested', note: 'Make the logo bigger', version: 2 })
    expect(db.design_previews[0].status).toBe('changes_requested')
  })

  it('writes only to the preview the token opens, whatever else the browser sends', async () => {
    const { token, db } = setup()
    await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil', preview_id: 'someone-elses', client_id: 'x' } as any)
    expect(db.design_preview_feedback[0].preview_id).toBe(ID)
    expect(Object.keys(db.design_preview_feedback[0]).sort()).toEqual(['client_name', 'created_at', 'decision', 'id', 'note', 'preview_id', 'version'])
  })

  it('refuses a decision about an older version than the link now shows', async () => {
    const { token, db } = setup({ current_version: 3 })
    const res = await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil' })
    expect(res).toMatchObject({ ok: false, stale: true })
    expect(db.design_preview_feedback).toHaveLength(0)
    expect(db.design_previews[0].status).toBe('shared')
  })

  it('tells the admins and whoever made and uploaded it, once the answer has gone back', async () => {
    const { token } = setup()
    await submitPreviewFeedback({ token, version: 2, decision: 'changes_requested', name: 'Anil', note: 'Make the logo bigger' })
    expect(mocks.notifyAdmins).not.toHaveBeenCalled()
    await runAfter()
    const sent = (mocks.notifyAdmins.mock.calls[0] as any[])[0]
    expect(sent).toMatchObject({
      type: 'design_preview_feedback', title: 'Changes requested · Sea Star',
      message: 'Website redesign · Version 2 · Anil: Make the logo bigger', link: `/dashboard/clients/${CLIENT}#design-previews`,
    })
    expect(sent.sourceKey).toMatch(/^design_preview_feedback:fb-/)
    expect((mocks.createNotification.mock.calls as any[][]).map(c => c[0].employeeId).sort()).toEqual(['emp-1', 'emp-2'])
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.objectContaining({ entityType: 'client', clientId: CLIENT, action: 'design_preview_changes_requested' }))
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/clients/${CLIENT}`)
  })
})

describe('rate limits per link', () => {
  it(`refuses once ${FEEDBACK_MAX_PER_WINDOW} decisions were recorded in the window`, async () => {
    const recent = Array.from({ length: FEEDBACK_MAX_PER_WINDOW }, (_, i) => ({ id: `old-${i}`, preview_id: ID, version: 2, created_at: new Date().toISOString() }))
    const { token, db } = setup({}, recent)
    const res = await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/Too many responses/) })
    expect(db.design_preview_feedback).toHaveLength(FEEDBACK_MAX_PER_WINDOW)
  })

  it('does not count decisions from before the window', async () => {
    const old = Array.from({ length: 9 }, (_, i) => ({ id: `old-${i}`, preview_id: ID, version: 2, created_at: '2020-01-01T00:00:00.000Z' }))
    const { token } = setup({}, old)
    expect((await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil' })).ok).toBe(true)
  })

  it('stops a link that keeps trying, before the database is asked', async () => {
    const { token } = setup({ revoked_at: '2026-12-01T00:00:00Z' })
    for (let i = 0; i < 20; i++) await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil' })
    const from = vi.spyOn(mocks.admin, 'from')
    const res = await submitPreviewFeedback({ token, version: 2, decision: 'approved', name: 'Anil' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/Too many responses/) })
    expect(from).not.toHaveBeenCalled()
  })
})
