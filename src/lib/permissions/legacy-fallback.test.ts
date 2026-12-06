import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * The pre-migration fallback in loadCurrentUser() must be taken ONLY when the
 * database says the new columns are missing.
 *
 * The fallback reads the old employee shape and answers `isAdmin` from the
 * legacy `role` column and `isArchived: false` for everyone. supabase-js does
 * not throw on a failed read, it returns `{ data: null, error }` — so a
 * timeout on the first read used to look exactly like "migration not applied"
 * and an archived or demoted person whose row still says role = super_admin
 * became an admin for the next 30 seconds.
 */

const adminFrom = vi.fn()
const getClaims = vi.fn()

type Answer = { data: unknown; error: { code?: string; message?: string } | null }

/** A chainable query stub whose single-row read resolves to `answer`. */
function queryStub(answer: Answer | (() => never)) {
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'limit', 'order', 'in', 'not']) chain[m] = vi.fn(() => chain)
  const read = async () => (typeof answer === 'function' ? answer() : answer)
  chain.maybeSingle = vi.fn(read)
  chain.single = vi.fn(read)
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null })
  return chain
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getClaims }, from: vi.fn() }),
  createAdminClient: () => ({ from: adminFrom }),
}))
vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>()
  return { ...actual, cache: (fn: unknown) => fn }
})
vi.mock('./dev-bypass', () => ({ devPermissionBypass: () => false }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const LEGACY_ROW = { id: 'emp-1', cqid: 'CQID001', email: 't@example.com', role: 'super_admin' }
const NEW_ROW = {
  id: 'emp-1', cqid: 'CQID001', email: 't@example.com', is_archived: true, date_of_birth: null,
  designation: { id: 'desig-1', name: 'Staff', is_admin: false },
}

/** Answer the employee reads in order: the new shape first, then the old one. */
function employeeReads(...answers: (Answer | (() => never))[]) {
  let call = 0
  adminFrom.mockImplementation((table: string) => {
    if (table !== 'employees') return queryStub({ data: [], error: null })
    const answer = answers[Math.min(call, answers.length - 1)]
    call += 1
    return queryStub(answer)
  })
  return () => call
}

describe('isMissingSchemaError', () => {
  it('is true only for a missing column or relationship', async () => {
    const { isMissingSchemaError } = await import('./check')
    expect(isMissingSchemaError({ code: '42703' })).toBe(true)
    expect(isMissingSchemaError({ code: 'PGRST204' })).toBe(true)
    expect(isMissingSchemaError({ code: 'PGRST200' })).toBe(true)
    expect(isMissingSchemaError({ code: '57014' })).toBe(false)      // statement timeout
    expect(isMissingSchemaError({ code: 'PGRST301' })).toBe(false)   // JWT / auth
    expect(isMissingSchemaError({ code: '' })).toBe(false)
    expect(isMissingSchemaError({})).toBe(false)
    expect(isMissingSchemaError(null)).toBe(false)
    expect(isMissingSchemaError(undefined)).toBe(false)
  })
})

describe('loadCurrentUser: the pre-migration fallback', () => {
  // loadCurrentUser caches per auth id for 30s, so every test is its own user.
  let userSeq = 0

  beforeEach(() => {
    vi.clearAllMocks()
    userSeq += 1
    getClaims.mockResolvedValue({ data: { claims: { sub: `legacy-user-${userSeq}` } } })
  })

  it('is taken when the new columns do not exist', async () => {
    employeeReads(
      { data: null, error: { code: '42703', message: 'column employees.is_archived does not exist' } },
      { data: LEGACY_ROW, error: null },
    )
    const { loadCurrentUser } = await import('./check')
    const user = await loadCurrentUser()
    expect(user?.employeeId).toBe('emp-1')
    expect(user?.isAdmin).toBe(true)
  })

  it('is NOT taken on a transient error: nobody becomes an admin from the old role column', async () => {
    const reads = employeeReads(
      { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } },
      { data: LEGACY_ROW, error: null },
    )
    const { loadCurrentUser } = await import('./check')
    expect(await loadCurrentUser()).toBeNull()
    expect(reads(), 'the old-shape read must not even be made').toBe(1)
  })

  it('is NOT taken when the read fails without an error code, or throws', async () => {
    employeeReads({ data: null, error: { message: 'TypeError: fetch failed' } }, { data: LEGACY_ROW, error: null })
    const { loadCurrentUser } = await import('./check')
    expect(await loadCurrentUser()).toBeNull()

    getClaims.mockResolvedValue({ data: { claims: { sub: `legacy-user-${userSeq}-thrown` } } })
    employeeReads(() => { throw new Error('socket hang up') }, { data: LEGACY_ROW, error: null })
    expect(await loadCurrentUser()).toBeNull()
  })

  it('does not cache the failure: the next request reads again and gets the real record', async () => {
    employeeReads({ data: null, error: { code: '57014' } })
    const { loadCurrentUser } = await import('./check')
    expect(await loadCurrentUser()).toBeNull()

    // Same person, the database is back. Their real (archived, non-admin)
    // record is what comes out, not a remembered "signed out".
    employeeReads({ data: NEW_ROW, error: null })
    const user = await loadCurrentUser()
    expect(user?.employeeId).toBe('emp-1')
    expect(user?.isAdmin).toBe(false)
    expect(user?.isArchived).toBe(true)
  })

  it('does not cache when the old-shape read itself fails', async () => {
    employeeReads({ data: null, error: { code: '42703' } }, { data: null, error: { code: '57014' } })
    const { loadCurrentUser } = await import('./check')
    expect(await loadCurrentUser()).toBeNull()

    employeeReads({ data: NEW_ROW, error: null })
    expect((await loadCurrentUser())?.employeeId).toBe('emp-1')
  })

  it('still answers "no such employee" when the read succeeds with no row', async () => {
    employeeReads({ data: null, error: null })
    const { loadCurrentUser } = await import('./check')
    expect(await loadCurrentUser()).toBeNull()
  })
})
