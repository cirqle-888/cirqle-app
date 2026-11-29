/**
 * "View as" is read-only for admin-only actions too.
 *
 * Previewing another ADMIN is the case that matters: the previewed identity is
 * an admin, so a guard that only asks "is this an admin?" hands every write
 * back, recorded under the other admin's name.
 *
 * The real guards and the real actions run here. Only the request and the
 * database are faked, and the fake notes every write that reaches it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const PREVIEW_REFUSAL = 'Preview is read-only. Exit preview to make changes.'

const REAL_ADMIN = '00000000-0000-4000-8000-00000000000a'
const OTHER_ADMIN = '00000000-0000-4000-8000-00000000000b'
const DESIGNER = '00000000-0000-4000-8000-00000000000c'
const SOME_ID = '00000000-0000-4000-8000-0000000000ff'

const person = (id: string, authId: string, isAdmin: boolean) => ({
  id, auth_id: authId, cqid: `CQID-${id.slice(-1)}`, email: '', is_archived: false, date_of_birth: null,
  designation: { id: isAdmin ? 'des-admin' : 'des-designer', name: isAdmin ? 'Admin' : 'Designer', is_admin: isAdmin },
})
const PEOPLE = [
  person(REAL_ADMIN, 'auth-admin', true),
  person(OTHER_ADMIN, 'auth-other-admin', true),
  person(DESIGNER, 'auth-designer', false),
]

/** Who is signed in, and who the "view as" cookie names. */
let signedIn: string | null = 'auth-admin'
let viewing: string | null = null
let reads: string[] = []
let writes: string[] = []

function table(name: string) {
  const eq: Record<string, unknown> = {}
  const one = () => name === 'employees'
    ? PEOPLE.find(p => (eq.auth_id ? p.auth_id === eq.auth_id : p.id === eq.id)) ?? null
    : null
  const builder: Record<string, unknown> = new Proxy({}, {
    get(_target, method: string) {
      if (method === 'then') {
        return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null, count: 0 }).then(ok, no)
      }
      if (method === 'maybeSingle' || method === 'single') {
        return () => Promise.resolve({ data: one(), error: null })
      }
      return (...args: unknown[]) => {
        if (['insert', 'update', 'upsert', 'delete'].includes(method)) writes.push(`${name}.${method}`)
        if (method === 'eq') eq[args[0] as string] = args[1]
        return builder
      }
    },
  })
  reads.push(name)
  return builder
}
const database = () => ({ from: table, rpc: (fn: string) => { writes.push(`rpc.${fn}`); return table(fn) } })

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), cache: <T,>(fn: T) => fn }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (cookie: string) => (cookie === 'cirqle_view_as' && viewing ? { value: viewing } : undefined),
  }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: <T,>(fn: T) => fn }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: signedIn ? { claims: { sub: signedIn } } : null }) },
  }),
  createAdminClient: () => database(),
  fetchAll: async () => ({ data: [], error: null }),
  fetchAllIn: async () => ({ data: [], error: null }),
  columnExists: async () => true,
}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => database() }))

import { invalidateUserCache, requireAdmin } from '@/lib/permissions/check'
import * as units from '@/app/(dashboard)/dashboard/units/actions'
import * as office from '@/app/(dashboard)/dashboard/units/office/actions'
import * as campaigns from '@/app/(dashboard)/dashboard/campaigns/actions'
import * as jobs from '@/app/(dashboard)/dashboard/admin/jobs/actions'
import * as reports from '@/app/(dashboard)/dashboard/reports/contribution-analysis/actions'

beforeEach(() => {
  signedIn = 'auth-admin'
  viewing = null
  reads = []
  writes = []
  invalidateUserCache()
})

type Outcome = { ok: boolean; error?: string }
const department: units.DepartmentInput = {
  name: 'Test department', kind: 'department' as units.DepartmentInput['kind'], color: null, categoryIds: [],
  revenueBasis: 'collected', sharesGeneralCosts: false, startMonth: '2026-01', endMonth: null, notes: null,
  isActive: true, teamSeesResults: false, partners: [], members: [],
}

/** Every action behind requireAdmin that changes something. */
const CHANGES: [string, () => Promise<Outcome>][] = [
  ['saveDepartment', () => units.saveDepartment(department)],
  ['deleteDepartment', () => units.deleteDepartment(SOME_ID)],
  ['assignInvoice', () => units.assignInvoice(SOME_ID, 'auto')],
  ['tagEntries', () => units.tagEntries([SOME_ID], 'auto')],
  ['saveGeneralCategories', () => units.saveGeneralCategories([])],
  ['setUnitMember', () => units.setUnitMember(SOME_ID, DESIGNER, null)],
  ['setClientDepartment', () => units.setClientDepartment(SOME_ID, null)],
  ['allocateEntry', () => units.allocateEntry(SOME_ID, { kind: 'general' })],
  ['applySuggestions', () => units.applySuggestions('2026-01')],
  ['setOfficeStaff', () => office.setOfficeStaff(DESIGNER, false)],
  ['setPersonPermission', () => office.setPersonPermission(DESIGNER, 'tasks.view_all', true)],
  ['finaliseCampaign', () => campaigns.finaliseCampaign(SOME_ID)],
  ['archiveCampaign', () => campaigns.archiveCampaign(SOME_ID)],
  ['deleteCampaign', () => campaigns.deleteCampaign(SOME_ID)],
  ['retryJob', () => jobs.retryJob(SOME_ID) as Promise<Outcome>],
  ['cancelJob', () => jobs.cancelJob(SOME_ID) as Promise<Outcome>],
  ['saveSystemReportLayout', () => reports.saveSystemReportLayout('contribution', {} as never)],
]

describe('while an admin previews another admin', () => {
  beforeEach(() => { viewing = OTHER_ADMIN })

  it('requireAdmin refuses', async () => {
    expect(await requireAdmin()).toEqual({ ok: false, error: PREVIEW_REFUSAL })
  })

  it.each(CHANGES)('%s is refused and changes nothing', async (_name, run) => {
    expect(await run()).toMatchObject({ ok: false, error: PREVIEW_REFUSAL })
    expect(writes).toEqual([])
  })

  it('the lists and checks that only read still answer', async () => {
    await jobs.fetchJobsSummary()
    await jobs.fetchRecentJobs()
    expect(reads.filter(t => t === 'system_jobs')).toHaveLength(2)
    const found = await units.findInvoices('x')
    const checked = await units.checkPerson(DESIGNER)
    expect([found, checked].map(r => (r.ok ? 'ok' : r.error))).toEqual(['ok', 'ok'])
    expect(writes).toEqual([])
  })
})

describe('without a preview', () => {
  it('an admin still gets through, and the fake sees the write', async () => {
    // The control for everything above: if a write could not be seen here,
    // "changes nothing" would prove nothing.
    expect(await requireAdmin()).toMatchObject({ ok: true, isAdmin: true, employeeId: REAL_ADMIN })
    await units.deleteDepartment(SOME_ID)
    expect(writes).toEqual(['business_units.delete'])
  })

  it('someone who is not an admin is refused', async () => {
    signedIn = 'auth-designer'
    expect(await requireAdmin()).toEqual({ ok: false, error: 'Admin access required.' })
    await units.deleteDepartment(SOME_ID)
    expect(writes).toEqual([])
  })

  it('a signed-out request is refused', async () => {
    signedIn = null
    expect(await requireAdmin()).toEqual({ ok: false, error: 'Not signed in.' })
  })
})
