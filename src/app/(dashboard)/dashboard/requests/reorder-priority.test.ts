import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Requests list shows a dragged order at once. The save behind it used to
// drop every error, so a half-saved order looked saved.

const db = vi.hoisted(() => ({
  /** request id -> the error its update answers with (none = saved). */
  failing: {} as Record<string, string>,
  ranks: {} as Record<string, number>,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/permissions/check', () => ({
  requirePermission: () => Promise.resolve({ ok: true, employeeId: 'emp-1' }),
  requireReadPermission: () => Promise.resolve({ ok: true }),
  resolveCurrentEmployeeId: () => Promise.resolve('emp-1'),
  loadCurrentUser: () => Promise.resolve(null),
}))
vi.mock('@/lib/requests/notify', () => ({ notifyRequesterStatus: vi.fn(), notifyNewRequest: vi.fn() }))
vi.mock('@/lib/settings/company-settings', () => ({ getCompanySettings: () => Promise.resolve({}) }))
vi.mock('@/lib/ai/request-capture', () => ({ aiParse: vi.fn(), findClient: vi.fn(), findService: vi.fn(), normalizeDate: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      update: (patch: { priority_rank: number }) => ({
        eq: (_c: string, id: string) => {
          if (db.failing[id]) return Promise.resolve({ error: { message: db.failing[id] } })
          db.ranks[id] = patch.priority_rank
          return Promise.resolve({ error: null })
        },
      }),
    }),
  }),
}))

import { reorderStaffPriority } from './actions'

beforeEach(() => {
  db.failing = {}
  db.ranks = {}
})

describe('reorderStaffPriority', () => {
  it('gives each request its place, first is 1', async () => {
    expect(await reorderStaffPriority(['r2', 'r1', 'r3'])).toEqual({ ok: true })
    expect(db.ranks).toEqual({ r2: 1, r1: 2, r3: 3 })
  })

  it('says so when part of the order did not save', async () => {
    db.failing = { r1: 'canceling statement due to statement timeout' }
    const res = await reorderStaffPriority(['r2', 'r1', 'r3'])
    // The old code answered ok.
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^The new order was not saved for 1 of 3 requests \(canceling statement/)
    expect(db.ranks).toEqual({ r2: 1, r3: 3 })
  })

  it('has nothing to do for an empty list', async () => {
    expect(await reorderStaffPriority([])).toEqual({ ok: true })
  })
})
