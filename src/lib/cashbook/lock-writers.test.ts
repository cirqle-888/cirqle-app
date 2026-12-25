import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The month lock is enforced in the app, not in the database, so a Cash Book
 * writer that does not ask is a way round it. Four did not: Mark Paid and Undo
 * on Payroll, the loss entry of a cancelled task, an ad top-up and a
 * profit-share payout. These tests drive each one against a scripted database
 * (with the real lock code) and watch which writes happen. The last block
 * scans the source for a writer with no lock check at all.
 */

type Answer = { data?: unknown; error?: unknown; count?: number | null }

const state = vi.hoisted(() => ({
  /** "table.op" -> one answer, or a list answered one call after another (the last repeats). */
  answers: {} as Record<string, unknown>,
  /** Every write as "table.op" (or "rpc.name"), in order, with what was written. */
  writes: [] as { call: string; payload: unknown }[],
}))

function answerFor(key: string): Answer {
  const a = state.answers[key] as Answer | Answer[] | undefined
  if (!a) return { data: [], error: null }
  if (!Array.isArray(a)) return a
  return a.length > 1 ? a.shift()! : a[0]
}

const adjustments = vi.hoisted(() => ({
  settleAdjustments: vi.fn(async () => ({ settled: 0 })),
  unsettleAdjustments: vi.fn(async () => ({ reopened: 0, pendingTotal: 0 })),
  loadAdjustmentPlacement: vi.fn(async () => ({ adjustmentFor: () => 0 })),
  pickAdjustmentTarget: vi.fn(),
  carryForwardShortfall: vi.fn(async () => undefined),
  dropCarryForward: vi.fn(async () => undefined),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/lib/permissions/check', () => {
  const ok = async () => ({ ok: true, employeeId: 'e1', isAdmin: true })
  return {
    requirePermission: ok, requireAnyPermission: ok, requireReadPermission: ok, requireAnyReadPermission: ok,
    requireAdmin: ok, loadCurrentUser: async () => null, hasPermission: () => true,
  }
})
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn(async () => undefined) }))
vi.mock('@/lib/utils/local-date', async original => ({
  ...(await original<typeof import('@/lib/utils/local-date')>()),
  todayISO: () => '2026-12-25',
}))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      let op = 'select'
      const q: Record<string, unknown> = {}
      const chain = new Proxy(q, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
              Promise.resolve(answerFor(`${table}.${op}`)).then(ok, fail)
          }
          if (prop === 'insert' || prop === 'update' || prop === 'delete') {
            return (payload?: unknown) => { op = prop; state.writes.push({ call: `${table}.${prop}`, payload }); return chain }
          }
          return () => chain
        },
      })
      return chain
    },
    rpc(name: string, args: unknown) {
      state.writes.push({ call: `rpc.${name}`, payload: args })
      return Promise.resolve(state.answers[`rpc.${name}`] ?? { data: null, error: null })
    },
  }),
}))

// Payroll: the figures are worked out elsewhere; here the payslip is ₹20,000.
vi.mock('@/lib/payroll/compute', () => ({
  computeMonthlyCommissions: vi.fn(async () => ({ ok: true, commissionByEmployee: {} })),
}))
vi.mock('@/lib/ownership/engine', () => ({ computeMonthlyOwnership: vi.fn(async () => ({})) }))
vi.mock('@/lib/payroll/adjustments', () => adjustments)

// Tasks: everything a cancel sets off after the task and the Cash Book.
vi.mock('@/lib/sync/integrity', () => ({ recalcTaskCommissions: vi.fn(), syncDraftInvoices: vi.fn(), syncDraftInvoiceExpenses: vi.fn() }))
vi.mock('@/lib/tasks/derived-billing-sync', () => ({
  recomputeDerivedTask: vi.fn(), resyncDerivedForSource: vi.fn(), resyncDerivedForMovedTask: vi.fn(),
}))
vi.mock('@/lib/requests/task-sync', () => ({ syncRequestStatusFromTask: vi.fn(), syncRequestStatusFromTasks: vi.fn() }))
vi.mock('@/lib/analytics/invalidate', () => ({ invalidateAnalyticsForDates: vi.fn() }))
vi.mock('@/lib/chat/work-thread-db', () => ({ detachSharedThreads: vi.fn() }))
vi.mock('@/lib/packages/auto-link', () => ({ autoLinkTaskPackage: vi.fn() }))

// Ad funds: the wallet and Meta side of a top-up.
vi.mock('@/app/(dashboard)/dashboard/advertising/actions', () => ({
  addClientFund: vi.fn(async () => ({ ok: true })),
  addCompanyFund: vi.fn(async () => ({ ok: true })),
  allocateToCampaign: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@/lib/advertising/meta-billing', () => ({ reconcileAccountFunding: vi.fn(), syncAccountBilling: vi.fn() }))
vi.mock('@/lib/advertising/ad-spend-invoicing', () => ({ syncAccountAdSpendLines: vi.fn() }))

// Profit sharing: one entitlement with ₹5,000 still pending, and cash to pay it.
vi.mock('@/lib/profit-sharing/load', () => ({
  loadModuleState: vi.fn(async () => ({
    entitlements: [{ id: 'ent1', runId: 'run1' }], settlements: [], runs: [{ id: 'run1', periodStart: '2026-10-01' }],
    valuations: [], agreements: [], reviews: [],
  })),
  loadRunInput: vi.fn(async () => ({})),
  pendingByEntitlement: () => new Map([['ent1', 5000]]),
  pendingByValuation: () => new Map(),
  recordEvent: vi.fn(async () => undefined),
  reserveBalance: () => 0,
  settingsOn: () => null,
}))
vi.mock('@/lib/profit-sharing/engine', async original => ({
  ...(await original<typeof import('@/lib/profit-sharing/engine')>()),
  computeRun: () => ({ freeCash: { cashAvailableInr: 1_000_000 } }),
}))

import { markPayrollPaid, markPayrollUnpaid } from '@/app/(dashboard)/dashboard/payroll/actions'
import { serverCancelTask } from '@/app/(dashboard)/dashboard/tasks/actions'
import { recordAdTopUp } from '@/app/(dashboard)/dashboard/advertising/funds/actions'
import { settle } from '@/app/(dashboard)/dashboard/finance/profit-sharing/actions'

const TIMEOUT = { data: null, error: { message: 'canceling statement due to statement timeout' } }
const OPEN = { data: [], error: null }
const locked = (month: number, year = 2026) => ({ data: [{ month, year }], error: null })
const calls = () => state.writes.map(w => w.call)

beforeEach(() => {
  state.answers = {}
  state.writes.length = 0
  vi.clearAllMocks()
})

describe('Mark Paid on Payroll', () => {
  const PAYSLIP = {
    employee_id: 'emp1', month: 12, year: 2026, status: 'pending',
    base_salary: 20000, bonus: 0, ownership_earned: 0, advances_deducted: 0, other_deductions: 0,
  }
  const PAY = {
    id: 'p1', employeeId: 'emp1', employeeCqid: 'CQID900', month: 12, year: 2026,
    finalNet: 20000, liveCommission: 0, salaryCategory: 'cat-fallback', bankAccountId: null,
  }
  const paying = (extra: Record<string, unknown> = {}) => ({
    'payroll.select': { data: PAYSLIP, error: null },
    'cashbook_payroll_allocations.select': OPEN,
    'period_locks.select': OPEN,
    'payroll.update': { data: [{ id: 'p1' }], error: null },
    'bank_accounts.select': { data: [{ id: 'b1', is_default: true }], error: null },
    'cashbook_categories.select': { data: { id: 'cat1' }, error: null },
    'cashbook_entries.insert': { data: { id: 'ce1' }, error: null },
    'cashbook_payroll_allocations.insert': { data: null, error: null },
    ...extra,
  })

  it('writes one outflow dated today, for the part not already paid by hand', async () => {
    state.answers = paying({ 'cashbook_payroll_allocations.select': { data: [{ allocated_amount: 5000 }], error: null } })
    const res = await markPayrollPaid(PAY)
    expect(res.ok).toBe(true)
    expect(calls()).toEqual(['payroll.update', 'cashbook_entries.insert', 'cashbook_payroll_allocations.insert'])
    expect(state.writes[1].payload).toMatchObject({
      type: 'outflow', entry_date: '2026-12-25', amount: 15000, amount_inr: 15000, reference: 'payroll:p1',
    })
  })

  it('pays nothing when today falls in a locked month', async () => {
    state.answers = paying({ 'period_locks.select': locked(12) })
    const res = await markPayrollPaid(PAY)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Nothing was paid\. December 2026 is locked\./)
    // The old code marked the payslip Paid and put the salary into the locked month.
    expect(calls()).toEqual([])
  })

  it('pays nothing when it cannot read what is already paid by hand', async () => {
    state.answers = paying({ 'cashbook_payroll_allocations.select': TIMEOUT })
    const res = await markPayrollPaid(PAY)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Nothing was paid — /)
    // The old code read the failure as "nothing allocated" and wrote the full ₹20,000.
    expect(calls()).toEqual([])
  })

  it('closes a payslip already paid in full by hand, lock or no lock, with no new entry', async () => {
    state.answers = paying({
      'cashbook_payroll_allocations.select': { data: [{ allocated_amount: 20000 }], error: null },
      'period_locks.select': locked(12),
    })
    const res = await markPayrollPaid(PAY)
    expect(res.ok).toBe(true)
    expect(calls()).toEqual(['payroll.update'])
  })
})

describe('Undo Payment on Payroll', () => {
  const PAID = {
    employee_id: 'emp1', month: 11, year: 2026, status: 'paid', net_salary: 20000,
    base_salary: 20000, commission_earned: 0, bonus: 0, ownership_earned: 0, advances_deducted: 0, other_deductions: 0,
  }
  const undoing = (extra: Record<string, unknown> = {}) => ({
    'payroll.select': { data: PAID, error: null },
    'cashbook_entries.select': { data: [{ id: 'ce1', entry_date: '2026-11-05' }], error: null },
    'period_locks.select': OPEN,
    ...extra,
  })

  it('puts the payslip back and takes its salary entry out of the Cash Book', async () => {
    state.answers = undoing()
    const res = await markPayrollUnpaid('p1')
    expect(res.ok).toBe(true)
    expect(res.warning).toBeUndefined()
    expect(calls()).toEqual([
      'payroll.update', 'cashbook_payroll_allocations.update', 'cashbook_entries.update', 'cashbook_payroll_allocations.update',
    ])
  })

  it('changes nothing when the salary entry sits in a locked month', async () => {
    state.answers = undoing({ 'period_locks.select': locked(11) })
    const res = await markPayrollUnpaid('p1')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Nothing was changed\. November 2026 is locked\./)
    // The old code deleted the entry from the locked month.
    expect(calls()).toEqual([])
    expect(adjustments.unsettleAdjustments).not.toHaveBeenCalled()
    expect(adjustments.dropCarryForward).not.toHaveBeenCalled()
  })

  it('changes nothing when the salary entry cannot be read', async () => {
    state.answers = undoing({ 'cashbook_entries.select': TIMEOUT })
    const res = await markPayrollUnpaid('p1')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Nothing was changed — /)
    // The old code read the failure as "no entry": Pending again, the outflow still in the books.
    expect(calls()).toEqual([])
  })

  it('says so when the payslip went back to Pending but its entry stayed', async () => {
    state.answers = undoing({ 'cashbook_entries.update': { data: null, error: { message: 'deadlock detected' } } })
    const res = await markPayrollUnpaid('p1')
    expect(res.ok).toBe(true)
    expect(res.warning).toMatch(/still in the Cash Book \(deadlock detected\)/)
  })
})

describe('the loss entry of a cancelled task', () => {
  const CANCEL = {
    taskId: 't1', taskTitle: 'Poster', cancelledBy: 'client', notes: null, honorContributions: true,
    lossAmount: 3500, completionPct: 70, recordCashbook: true, taskDate: '2026-11-20', clientName: 'Corner Shop',
  }
  const cancelling = (extra: Record<string, unknown> = {}) => ({
    'tasks.select': { data: { status: 'in_progress', client_id: 'c1', service_id: 's1', task_date: '2026-11-20', billing_mode: null }, error: null },
    'period_locks.select': OPEN,
    'tasks.update': { data: [{ id: 't1' }], error: null },
    'cashbook_entries.insert': { data: null, error: null },
    ...extra,
  })

  it('goes into the Cash Book on the date of the task', async () => {
    state.answers = cancelling()
    const res = await serverCancelTask(CANCEL)
    expect(res).toEqual({ ok: true })
    expect(calls()).toEqual(['tasks.update', 'cashbook_entries.insert'])
    expect(state.writes[1].payload).toMatchObject({ type: 'outflow', amount_inr: 3500, entry_date: '2026-11-20' })
  })

  it('does not cancel the task when the loss would land in a locked month', async () => {
    state.answers = cancelling({ 'period_locks.select': locked(11) })
    const res = await serverCancelTask(CANCEL)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^November 2026 is locked\..* The task was not cancelled\./)
    // The old code cancelled it and wrote the loss into the locked month.
    expect(calls()).toEqual([])
  })

  it('cancels without asking the lock when no Cash Book entry is wanted', async () => {
    state.answers = cancelling({ 'period_locks.select': TIMEOUT })
    const res = await serverCancelTask({ ...CANCEL, recordCashbook: false })
    expect(res).toEqual({ ok: true })
    expect(calls()).toEqual(['tasks.update'])
  })

  it('says so when the task is cancelled but the loss did not save', async () => {
    state.answers = cancelling({ 'cashbook_entries.insert': { data: null, error: { message: 'deadlock detected' } } })
    const res = await serverCancelTask(CANCEL)
    // The old code did not read this answer and said nothing.
    expect(res.ok).toBe(true)
    expect(res.warning).toMatch(/^The task is cancelled, but the loss was not recorded in the Cash Book \(deadlock detected\)/)
  })
})

describe('an ad top-up', () => {
  const TOP_UP = { clientId: 'c1', adAccountId: 'acc1', amount: 5000, entryDate: '2026-11-20' }

  it('is refused in a locked month before anything is written', async () => {
    state.answers = { 'period_locks.select': locked(11) }
    const res = await recordAdTopUp(TOP_UP)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^November 2026 is locked\./)
    expect(calls()).toEqual([])
  })

  it('goes into an open month on its date', async () => {
    state.answers = {
      'period_locks.select': OPEN,
      'ad_accounts.select': { data: { id: 'acc1', name: 'Shop ads', account_id: 'act_1', currency: 'INR' }, error: null },
      'clients.select': { data: { id: 'c1', name: 'Corner Shop', code: 'CS' }, error: null },
      'bank_accounts.select': { data: { id: 'b1', name: 'Main' }, error: null },
      'cashbook_categories.select': { data: { id: 'cat1' }, error: null },
      'cashbook_entries.insert': { data: { id: 'ce1' }, error: null },
      'ad_wallet_ledger.select': { data: { id: 'w1' }, error: null },
      'ad_projects.select': OPEN,
    }
    const res = await recordAdTopUp(TOP_UP)
    expect(res.ok).toBe(true)
    expect(calls()).toEqual(['cashbook_entries.insert'])
    expect(state.writes[0].payload).toMatchObject({ type: 'outflow', amount: 5000, entry_date: '2026-11-20', ad_account_id: 'acc1' })
  })
})

describe('a profit-share payout', () => {
  const PAYOUT = {
    entitlementId: 'ent1', deviceValuationId: null, kind: 'paid' as const, amountInr: 1000,
    settledOn: '2026-11-20', reason: null, reviewId: null, cashAck: null,
  }

  it('is refused when it would add an entry to a locked month', async () => {
    state.answers = { 'period_locks.select': locked(11) }
    const res = await settle({ ...PAYOUT, cash: { mode: 'create', bankAccountId: 'b1', entryId: null } })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^November 2026 is locked\./) })
    expect(calls()).toEqual([])
  })

  it('goes through in an open month', async () => {
    state.answers = { 'period_locks.select': OPEN }
    const res = await settle({ ...PAYOUT, cash: { mode: 'create', bankAccountId: 'b1', entryId: null } })
    expect(res.ok).toBe(true)
    expect(calls()).toEqual(['rpc.profit_share_settle'])
  })

  it('may link an entry that is already in the books, whatever its month', async () => {
    state.answers = { 'period_locks.select': locked(11) }
    const res = await settle({ ...PAYOUT, cash: { mode: 'link', bankAccountId: null, entryId: 'ce1' } })
    expect(res.ok).toBe(true)
    expect(calls()).toEqual(['rpc.profit_share_settle'])
  })
})

describe('every Cash Book writer asks the month lock', () => {
  /**
   * Files that write `cashbook_entries` and do NOT ask the lock, each with the
   * reason. A new file here needs a reason as good as these.
   */
  const NOT_ASKED: Record<string, string> = {
    // Admin-only repair page that writes from the browser by design (restore,
    // permanent delete, re-link). Known gap: only a database trigger can hold it.
    'src/app/(dashboard)/dashboard/cashbook/reconciliation/reconciliation-client.tsx': 'admin repair tool, browser-side',
    // reverseInvoicePaymentCashbook is defined but called from nowhere.
    'src/app/(dashboard)/dashboard/invoices/invoices-client.tsx': 'dead code',
  }
  const WRITE = /from\(\s*['"]cashbook_entries['"]\s*\)\s*\.\s*(insert|upsert|update|delete)\s*\(/

  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) sourceFiles(path, out)
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !path.includes('__tests__')) out.push(path)
    }
    return out
  }

  /** The code of a file without its comments (a usage example in a comment is not a writer). */
  const code = (path: string) => readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

  const root = process.cwd()
  const writers = sourceFiles(join(root, 'src'))
    .filter(path => WRITE.test(code(path)))
    .map(path => path.slice(root.length + 1).split('\\').join('/'))

  it('finds the writers it is meant to watch', () => {
    expect(writers).toContain('src/app/(dashboard)/dashboard/cashbook/actions.ts')
    expect(writers).toContain('src/app/(dashboard)/dashboard/payroll/actions.ts')
    expect(writers.length).toBeGreaterThanOrEqual(12)
  })

  it('has no writer without a lock check except the listed ones', () => {
    // The recurring-expenses cron reads the locks once and tests each date itself.
    const unasked = writers.filter(file => !/cashbookLockError\(|lockedMonthsIn\(/.test(code(join(root, file))))
    expect(unasked.sort()).toEqual(Object.keys(NOT_ASKED).sort())
  })

  it('still has nothing calling the dead browser-side delete', () => {
    const src = readFileSync(join(root, 'src/app/(dashboard)/dashboard/invoices/invoices-client.tsx'), 'utf8')
    expect(src.match(/reverseInvoicePaymentCashbook/g)).toHaveLength(1)
  })

  it('checks the lock before a profit-share payout reaches the database function that writes the entry', () => {
    const src = readFileSync(join(root, 'src/app/(dashboard)/dashboard/finance/profit-sharing/actions.ts'), 'utf8')
    expect(src.indexOf('cashbookLockError(admin, [input.settledOn])')).toBeGreaterThan(-1)
    expect(src.indexOf('cashbookLockError(admin, [input.settledOn])')).toBeLessThan(src.indexOf("admin.rpc('profit_share_settle'"))
  })
})
