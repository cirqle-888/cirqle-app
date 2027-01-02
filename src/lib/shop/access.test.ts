import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

/**
 * Who gets into the shop: the office by permission alone, the Memoura team
 * held to Memoura's rows, every other unit's team (and unit staff) kept out.
 */

vi.mock('server-only', () => ({}))

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failing: new Set<string>(),
  guard: { ok: true, employeeId: 'mini', isAdmin: false } as Record<string, unknown>,
}))

function query(table: string) {
  const filters: ((r: Record<string, unknown>) => boolean)[] = []
  const rows = () => (state.tables[table] ?? []).filter(r => filters.every(f => f(r)))
  const error = () => (state.failing.has(table) ? { message: `${table} is down` } : null)
  const q = {
    select: () => q,
    limit: () => q,
    eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q },
    in: (c: string, v: unknown[]) => { filters.push(r => v.includes(r[c])); return q },
    maybeSingle: async () => ({ data: error() ? null : rows()[0] ?? null, error: error() }),
    then: (done: (r: unknown) => unknown) => Promise.resolve({ data: error() ? null : rows(), error: error() }).then(done),
  }
  return q
}
const admin = { from: query }

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin }))
vi.mock('@/lib/permissions/check', () => ({
  hasPermission: (me: { permissions: Set<string> } | null, k: string) => !!me?.permissions.has(k),
  requirePermission: async () => state.guard,
}))

import { requireShop, shopAccess } from './access'

type Args = Parameters<typeof shopAccess>
const person = (employeeId: string, perms: string[] = ['orders.view', 'orders.manage'], isAdmin = false) =>
  ({ employeeId, isAdmin, permissions: new Set(perms) }) as unknown as Args[1]
const look = (me: Args[1]) => shopAccess(admin as unknown as Args[0], me)
const as = (employeeId: string, isAdmin = false) => { state.guard = { ok: true, employeeId, isAdmin } }

beforeEach(() => {
  state.failing.clear()
  state.tables = {
    brands: [{ id: 'b-mem', slug: 'memoura' }, { id: 'b-cq', slug: 'cirqle-works' }],
    service_categories: [{ id: 'gifts', brand_id: 'b-mem' }, { id: 'flyers', brand_id: null }],
    business_units: [
      { id: 'u-mem', slug: 'memoura', name: 'Memoura', category_ids: ['gifts'], is_active: true },
      { id: 'u-fly', slug: 'flyers', name: 'Flyers', category_ids: ['flyers'], is_active: true },
    ],
    business_unit_members: [
      { unit_id: 'u-mem', employee_id: 'mini', role: 'member' },
      { unit_id: 'u-mem', employee_id: 'helper', role: 'staff' },
      { unit_id: 'u-fly', employee_id: 'designer', role: 'member' },
    ],
    shop_orders: [{ id: 'o-mem', brand_id: 'b-mem' }, { id: 'o-other', brand_id: 'b-cq' }],
  }
  as('mini')
})

describe('shop pages', () => {
  it('hold the Memoura team to Memoura', async () => {
    expect(await look(person('mini'))).toEqual({ canView: true, canManage: true, onlyBrandId: 'b-mem' })
  })
  it('do not narrow the office or an admin', async () => {
    expect(await look(person('office'))).toEqual({ canView: true, canManage: true, onlyBrandId: null })
    expect((await look(person('boss', [], true))).canManage).toBe(true)
  })
  it('stay closed to another unit’s team and to unit staff, even with the permission', async () => {
    expect((await look(person('designer'))).canView).toBe(false)
    expect((await look(person('helper'))).canView).toBe(false)
  })
  it('need the permission, and view alone does not manage', async () => {
    expect((await look(person('mini', []))).canView).toBe(false)
    expect((await look(null)).canView).toBe(false)
    expect((await look(person('mini', ['orders.view']))).canManage).toBe(false)
  })
  it('never open on a failed read', async () => {
    for (const t of ['business_unit_members', 'business_units', 'brands', 'service_categories']) {
      state.failing = new Set([t])
      await expect(look(person('mini')), t).rejects.toThrow()
    }
  })
})

describe('shop writes', () => {
  it('let the Memoura team change Memoura’s orders only', async () => {
    expect(await requireShop('o-mem')).toMatchObject({ ok: true, onlyBrandId: 'b-mem' })
    expect((await requireShop('o-other')).ok).toBe(false)
    expect((await requireShop('')).ok).toBe(false)
  })
  it('leave the office and admins as they were', async () => {
    as('office'); expect(await requireShop('o-other')).toMatchObject({ ok: true, onlyBrandId: null })
    as('boss', true); expect((await requireShop('o-other')).ok).toBe(true)
  })
  it('refuse another unit’s team, a failed permission and a failed read', async () => {
    as('designer'); expect((await requireShop()).ok).toBe(false)
    state.guard = { ok: false, error: 'No.' }; expect(await requireShop()).toEqual({ ok: false, error: 'No.' })
    as('mini'); state.failing = new Set(['business_unit_members']); expect((await requireShop()).ok).toBe(false)
  })
  it('go through requireShop in every action file of the shop', () => {
    for (const area of ['orders', 'shop']) {
      const dir = join(process.cwd(), 'src/app/(dashboard)/dashboard', area)
      for (const f of (readdirSync(dir, { recursive: true }) as string[]).filter(n => /actions\.ts$/.test(n))) {
        const src = readFileSync(join(dir, f), 'utf8')
        const actions = src.match(/^export async function /gm)?.length ?? 0
        // stockHistory only reads, so it uses the pages' check.
        const checks = (src.match(/await requireShop\(/g)?.length ?? 0) + (/^export async function stockHistory/m.test(src) ? src.match(/await shopAccess\(/g)?.length ?? 0 : 0)
        expect(checks, `${area}/${f}`).toBe(actions)
      }
    }
  })
})
