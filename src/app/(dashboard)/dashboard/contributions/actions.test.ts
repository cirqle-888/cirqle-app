import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Mocks ────────────────────────────────────────────────────────────────────

let mockGuard = vi.fn()
let monthProtected = false
let existingScores: any[] = []
let rawContributions: { id: string }[] = []
const deleteFilters: { table: string; filters: Record<string, string> }[] = []
let rpcError: any = null
let recalcResult: any = { ok: true, processed: 1, updated: 1, deleted: 0, skippedFinalized: 0, changedMonths: ['2026-08'] }
const captured: Record<string, any[]> = { contributions: [], contribution_scores: [], task_tools: [] }
const rpcCalls: { fn: string; args: any }[] = []
const deleted: string[] = []
const updatedTables: string[] = []
const loggedActivity: any[] = []
const recordAdjustmentsCalls: { month: number; year: number }[] = []
const recalcCalls: { taskIds: string[]; opts: any }[] = []
const analyticsBusts: (string | null | undefined)[][] = []
let recordedAdjustments = 0

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const P1 = '33333333-3333-4333-8333-333333333333'
const P2 = '44444444-4444-4444-8444-444444444444'

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}))
vi.mock('@/lib/permissions/check', () => ({
  requireAnyPermission: (...a: any[]) => mockGuard(...a),
  requirePermission: (...a: any[]) => mockGuard(...a),
  loadCurrentUser: () => Promise.resolve({ isAdmin: true }),
  hasPermission: () => true,
}))
vi.mock('@/lib/permissions/keys', () => ({
  PERMS: { CONTRIBUTIONS_EDIT: 'contributions.edit', TASKS_CREATE: 'tasks.create', CONTRIBUTIONS_VIEW_EARNINGS: 'contributions.view_earnings' },
}))
vi.mock('@/lib/payroll/compute', () => ({
  isTaskMonthProtected: () => Promise.resolve(monthProtected),
}))
vi.mock('@/lib/analytics/invalidate', () => ({
  invalidateAnalyticsForDates: (dates: (string | null | undefined)[]) => {
    analyticsBusts.push(dates)
    return Promise.resolve([])
  },
}))
vi.mock('@/lib/activity/log', () => ({
  logActivity: (input: any) => { loggedActivity.push(input); return Promise.resolve() },
}))
vi.mock('@/lib/payroll/adjustments', () => ({
  recordAdjustments: (_admin: any, month: number, year: number) => {
    recordAdjustmentsCalls.push({ month, year })
    return Promise.resolve({ recorded: recordedAdjustments })
  },
}))
// The single server-side earnings writer. Its own behaviour is covered in
// lib/contributions/*.test.ts; here we check the action calls it.
vi.mock('@/lib/contributions/recalc', () => ({
  recalcTaskEarnings: (_admin: any, taskIds: string[], opts: any) => {
    recalcCalls.push({ taskIds, opts })
    return Promise.resolve(recalcResult)
  },
}))
vi.mock('@/lib/sync/integrity', () => ({
  syncDraftInvoices: () => Promise.resolve({}),
}))
vi.mock('@/lib/requests/task-sync', () => ({
  syncRequestStatusFromTask: () => Promise.resolve(),
}))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args: any) => {
      rpcCalls.push({ fn, args })
      return Promise.resolve({ error: rpcError })
    },
    from: (table: string) => ({
      select: () => {
        const chain: Record<string, unknown> = {
          eq: () => chain,
          gt: () => chain,
          not: () => chain,
          limit: () => Promise.resolve({ data: rawContributions, error: null }),
          maybeSingle: () => Promise.resolve({
            data: { id: 't1', status: 'pending', task_date: '2026-08-01', title: 'Poster' },
            error: null,
          }),
          then: (r: any) => r({ data: existingScores, error: null }),
        }
        return chain
      },
      insert: (rows: any) => {
        captured[table] = (captured[table] ?? []).concat(rows)
        return Promise.resolve({ error: null })
      },
      delete: () => ({
        eq: (col: string, val: string) => {
          deleted.push(table)
          const filters: Record<string, string> = { [col]: val }
          return Object.assign(Promise.resolve({ error: null }), {
            eq: (c: string, v: string) => { filters[c] = v; deleteFilters.push({ table, filters }); return Promise.resolve({ error: null }) },
          })
        },
      }),
      update: () => ({ eq: () => { updatedTables.push(table); return Promise.resolve({ error: null }) } }),
    }),
  }),
}))

import { saveTaskContributions, removeImportedScore } from './actions'

beforeEach(() => {
  mockGuard = vi.fn(() => Promise.resolve({ ok: true, employeeId: 'me' }))
  monthProtected = false
  existingScores = []
  rawContributions = []
  deleteFilters.length = 0
  rpcError = null
  recalcResult = { ok: true, processed: 1, updated: 1, deleted: 0, skippedFinalized: 0, changedMonths: ['2026-08'] }
  recordedAdjustments = 0
  for (const k of Object.keys(captured)) captured[k] = []
  rpcCalls.length = 0
  deleted.length = 0
  updatedTables.length = 0
  loggedActivity.length = 0
  recordAdjustmentsCalls.length = 0
  recalcCalls.length = 0
  analyticsBusts.length = 0
})

describe('saveTaskContributions', () => {
  it('refuses without the contributions.edit permission', async () => {
    mockGuard = vi.fn(() => Promise.resolve({ ok: false, error: 'Forbidden' }))
    const res = await saveTaskContributions({ taskId: 't1', contributions: {} })
    expect(res.ok).toBe(false)
    expect(res.error).toBe('Forbidden')
    expect(rpcCalls).toHaveLength(0)
    expect(recalcCalls).toHaveLength(0)
  })

  it('never stores earnings from the browser: the server computes them', async () => {
    const res = await saveTaskContributions({
      taskId: 't1',
      contributions: { [P1]: { [A]: 2 } },
      // A hand-made call trying to smuggle figures in is ignored.
      ...({ scores: [{ employeeId: A, scorePercentage: 100, earnings: 999999 }] } as object),
    })
    expect(res.ok).toBe(true)
    expect(captured.contribution_scores).toHaveLength(0)
    expect(recalcCalls).toEqual([{ taskIds: ['t1'], opts: { userId: 'me', allowClosed: true } }])
  })

  it('a closed month is recomputed on the server too, then corrected via adjustments', async () => {
    monthProtected = true
    recordedAdjustments = 2
    const res = await saveTaskContributions({ taskId: 't1', contributions: { [P1]: { [A]: 1 } } })
    expect(res.ok).toBe(true)
    expect(res.closedPeriod).toBe(true)
    expect(recalcCalls[0].opts.allowClosed).toBe(true)
    expect(recordAdjustmentsCalls).toEqual([{ month: 8, year: 2026 }])
    expect(res.adjustmentsRecorded).toBe(2)
    expect(res.correctedMonth).toMatch(/2026/)
  })

  it('reports a failed recalculation instead of success', async () => {
    recalcResult = { ok: false, error: 'Could not read earnings settings: timeout' }
    const res = await saveTaskContributions({ taskId: 't1', contributions: { [P1]: { [A]: 1 } } })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/timeout/)
  })

  it('never advances task status in a closed month', async () => {
    monthProtected = true
    await saveTaskContributions({ taskId: 't1', contributions: {}, markDone: true })
    expect(updatedTables).not.toContain('tasks')

    monthProtected = false
    updatedTables.length = 0
    await saveTaskContributions({ taskId: 't1', contributions: {}, markDone: true })
    expect(updatedTables).toContain('tasks')
    expect(loggedActivity.some(a => a.action === 'status_changed')).toBe(true)
  })

  it('audits the correction with actor, month, reason and a before/after diff', async () => {
    monthProtected = true
    existingScores = [
      { employee_id: A, score_percentage: 40, earnings_inr: 200, is_manual_override: false },
    ]
    await saveTaskContributions({ taskId: 't1', contributions: {}, reason: 'Task remembered late' })

    const entry = loggedActivity.find(a => a.action === 'contribution_corrected_closed_period')
    expect(entry, 'a closed-period edit must never be silent').toBeDefined()
    expect(entry.actorId).toBe('me')
    expect(entry.note).toBe('Task remembered late')
    expect(entry.detail.month).toBe(8)
    expect(entry.detail.year).toBe(2026)
    expect(Array.isArray(entry.detail.scores)).toBe(true)
  })

  it('leaves an open month on the plain save path — no correction machinery', async () => {
    const res = await saveTaskContributions({ taskId: 't1', contributions: {} })
    expect(res.closedPeriod).toBeUndefined()
    expect(recordAdjustmentsCalls).toHaveLength(0)
    expect(loggedActivity.some(a => a.action === 'contribution_saved')).toBe(true)
  })

  it('clears the cached analytics for the TASK\'s month, not for today', async () => {
    await saveTaskContributions({ taskId: 't1', contributions: {} })
    expect(analyticsBusts.flat()).toEqual(['2026-08-01'])
  })

  it('counts manual overrides, which the recalculation leaves alone', async () => {
    existingScores = [
      { employee_id: A, is_manual_override: true },
      { employee_id: B, is_manual_override: false },
    ]
    const res = await saveTaskContributions({ taskId: 't1', contributions: {} })
    expect(res.preservedOverrides).toBe(1)
  })

  it('drops zero, negative and unassigned (null-employee) values in one transaction', async () => {
    await saveTaskContributions({
      taskId: 't1',
      contributions: { [P1]: { [A]: 5, [B]: 0, null: 1 }, [P2]: { [A]: -1 } },
      toolIds: [P2],
    })
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0].fn).toBe('replace_task_contributions')
    expect(rpcCalls[0].args.p_contributions).toEqual([{ employee_id: A, parameter_id: P1, value: 5 }])
    expect(rpcCalls[0].args.p_tool_ids).toEqual([P2])
    expect(deleted).toHaveLength(0)
  })

  it('falls back to delete + insert while the database function is not installed', async () => {
    rpcError = { code: 'PGRST202', message: 'Could not find the function' }
    const res = await saveTaskContributions({ taskId: 't1', contributions: { [P1]: { [A]: 2 } } })
    expect(res.ok).toBe(true)
    expect(deleted).toEqual(['contributions', 'task_tools'])
    expect(captured.contributions).toHaveLength(1)
  })
})

describe('removeImportedScore', () => {
  const T = '55555555-5555-4555-8555-555555555555'

  it('refuses without the contributions.edit permission', async () => {
    mockGuard = vi.fn(() => Promise.resolve({ ok: false, error: 'Forbidden' }))
    const res = await removeImportedScore({ taskId: T, employeeId: A })
    expect(res).toEqual({ ok: false, error: 'Forbidden' })
    expect(deleted).toHaveLength(0)
  })

  it('deletes only that person on that task, and logs it', async () => {
    existingScores = [
      { employee_id: A, score_percentage: 100, earnings_inr: 1014.61 },
      { employee_id: B, score_percentage: 50, earnings_inr: 10 },
    ]
    const res = await removeImportedScore({ taskId: T, employeeId: A })
    expect(res.ok).toBe(true)
    expect(deleteFilters).toEqual([{ table: 'contribution_scores', filters: { task_id: T, employee_id: A } }])
    expect(deleted).toEqual(['contribution_scores'])
    expect(recalcCalls).toHaveLength(0)
    expect(loggedActivity[0]).toMatchObject({ action: 'contribution_saved', detail: { removed_employee_id: A } })
    expect(analyticsBusts).toEqual([['2026-08-01']])
  })

  it('refuses when the task has parameters filled in', async () => {
    existingScores = [{ employee_id: A, score_percentage: 100, earnings_inr: 5 }]
    rawContributions = [{ id: 'c1' }]
    const res = await removeImportedScore({ taskId: T, employeeId: A })
    expect(res.ok).toBe(false)
    expect(deleted).toHaveLength(0)
  })

  it('refuses when the person has no score on the task', async () => {
    existingScores = [{ employee_id: B, score_percentage: 100, earnings_inr: 5 }]
    const res = await removeImportedScore({ taskId: T, employeeId: A })
    expect(res.ok).toBe(false)
    expect(deleted).toHaveLength(0)
  })

  it('rejects ids that are not uuids', async () => {
    const res = await removeImportedScore({ taskId: 't1', employeeId: A })
    expect(res.ok).toBe(false)
    expect(deleted).toHaveLength(0)
  })

  it('in a closed month: audited as a correction and queued for the next open payroll', async () => {
    monthProtected = true
    recordedAdjustments = 1
    existingScores = [{ employee_id: A, score_percentage: 100, earnings_inr: 1014.61 }]
    const res = await removeImportedScore({ taskId: T, employeeId: A })
    expect(res).toMatchObject({ ok: true, closedPeriod: true, adjustmentsRecorded: 1 })
    expect(loggedActivity[0].action).toBe('contribution_corrected_closed_period')
    expect(recordAdjustmentsCalls).toEqual([{ month: 8, year: 2026 }])
  })
})
