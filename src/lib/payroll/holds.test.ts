import { describe, it, expect } from 'vitest'
import { createHold, releaseHold, holdRefusal, isHeld, isHoldRow, isReleaseRow, holdNoteOf } from './holds'
import { pendingAdjustmentTotals, settleAdjustments, unsettleAdjustments } from './adjustments'

/**
 * A hold is real money kept back from one payslip and paid on another. These
 * follow the rupees through the ledger exactly as payroll reads it: what the
 * payslip carries (pendingAdjustmentTotals), what a payment discharges
 * (settleAdjustments), and what is still waiting.
 */

type Row = Record<string, unknown> & { id: string }

/** Just enough of the database for the adjustment ledger. */
function ledger(seed: Omit<Row, 'id'>[] = []) {
  let n = 0
  const rows: Row[] = seed.map(r => ({ id: `seed${++n}`, settled_at: null, settled_month: null, settled_year: null, breakdown: null, ...r }))
  const query = () => {
    const filters: ((r: Row) => boolean)[] = []
    let mode: 'select' | 'update' | 'delete' = 'select'
    let patch: Record<string, unknown> = {}
    const q = {
      select: () => q,
      order: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return q },
      is: (k: string, v: unknown) => { filters.push(r => (r[k] ?? null) === v); return q },
      update: (p: Record<string, unknown>) => { mode = 'update'; patch = p; return q },
      delete: () => { mode = 'delete'; return q },
      insert: (list: Record<string, unknown>[]) => {
        for (const r of list) rows.push({ id: `row${++n}`, settled_at: null, settled_month: null, settled_year: null, ...r })
        return Promise.resolve({ error: null })
      },
      then: (done: (v: { data: Row[]; error: null }) => unknown) => {
        const hit = rows.filter(r => filters.every(f => f(r)))
        if (mode === 'update') hit.forEach(r => Object.assign(r, patch))
        if (mode === 'delete') hit.forEach(r => rows.splice(rows.indexOf(r), 1))
        return Promise.resolve(done({ data: hit.map(r => ({ ...r })), error: null }))
      },
    }
    return q
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: { from: () => query() } as any, rows }
}

const correction = { employee_id: 'e1', source_month: 10, source_year: 2026, amount_inr: 1312, reason: 'contribution_delta' }
const hold = (db: unknown, amount = 1071) => createHold(db as never, { employeeId: 'e1', month: 11, year: 2026, amount, note: '#2125 Package Design', actorId: 'admin' })
const onPayslip = async (db: unknown) => (await pendingAdjustmentTotals(db as never)).e1 ?? 0
const sum = (rows: Row[]) => rows.reduce((s, r) => s + Number(r.amount_inr), 0)

describe('holding part of a payslip', () => {
  it('takes the amount off this payslip and keeps it waiting', async () => {
    const { db, rows } = ledger([correction])
    expect(await onPayslip(db)).toBe(1312)
    const made = await hold(db)
    expect(made.ok).toBe(true)
    expect(await onPayslip(db)).toBe(241)            // 1,312 − 1,071
    expect(rows.filter(isHeld)).toHaveLength(1)
    expect(holdNoteOf(rows.find(isHeld)!)).toBe('#2125 Package Design')
  })

  it('never loses or invents a rupee: the two halves always cancel', async () => {
    const { db, rows } = ledger([correction])
    await hold(db, 1071.5)
    expect(sum(rows.filter(r => isHoldRow(r) || isReleaseRow(r)))).toBe(0)
    expect(sum(rows)).toBe(1312)
  })

  it('paying the payslip does not discharge the waiting half', async () => {
    const { db, rows } = ledger([correction])
    await hold(db)
    await settleAdjustments(db, 'e1', 11, 2026)
    const waiting = rows.find(isHeld)!
    expect(waiting.settled_at).toBeNull()
    expect(rows.filter(r => r.settled_at).map(r => r.amount_inr).sort()).toEqual([-1071, 1312])
    expect(await onPayslip(db)).toBe(0)              // December owes nothing yet
  })

  it('"Pay now" after the payslip is paid puts it on the next one, once', async () => {
    const { db, rows } = ledger([correction])
    const made = await hold(db)
    await settleAdjustments(db, 'e1', 11, 2026)
    const out = await releaseHold(db, (made as { key: string }).key)
    expect(out).toMatchObject({ ok: true, outcome: 'released', employeeId: 'e1' })
    expect(await onPayslip(db)).toBe(1071)
    await settleAdjustments(db, 'e1', 12, 2026)
    expect(rows.every(r => r.settled_at)).toBe(true)
    expect(await onPayslip(db)).toBe(0)
    // Paid across the two months: exactly the correction, no more.
    expect(sum(rows)).toBe(1312)
    // A second release finds nothing to release.
    expect((await releaseHold(db, (made as { key: string }).key)).ok).toBe(false)
  })

  it('removing a hold before the payslip is paid restores the full amount', async () => {
    const { db, rows } = ledger([correction])
    const made = await hold(db)
    const out = await releaseHold(db, (made as { key: string }).key)
    expect(out).toMatchObject({ ok: true, outcome: 'removed' })
    expect(rows).toHaveLength(1)
    expect(await onPayslip(db)).toBe(1312)
  })

  it('undoing the payment brings back the held-from payslip as it was paid', async () => {
    const { db } = ledger([correction])
    await hold(db)
    await settleAdjustments(db, 'e1', 11, 2026)
    await unsettleAdjustments(db, 'e1', 11, 2026)
    expect(await onPayslip(db)).toBe(241)            // still without the held part
  })

  it('works with no correction at all: held from this month\'s own pay', async () => {
    const { db } = ledger()
    await hold(db, 500)
    expect(await onPayslip(db)).toBe(-500)
  })

  it('an unknown hold is refused', async () => {
    const { db } = ledger([correction])
    expect(await releaseHold(db, 'nope')).toEqual({ ok: false, error: 'This hold no longer exists.' })
  })
})

describe('holdRefusal', () => {
  const pending = { status: 'pending', net: 4452 }
  it('allows up to what the payslip pays', () => {
    expect(holdRefusal(1071, pending)).toBeNull()
    expect(holdRefusal(4452, pending)).toBeNull()
  })
  it('refuses more than the payslip pays — the net cannot go below zero', () => {
    expect(holdRefusal(4453, pending)).toMatch(/Only ₹4,452/)
  })
  it.each([0, -5, NaN])('refuses %s', n => { expect(holdRefusal(n, pending)).toBe('Enter the amount to hold.') })
  it('refuses a paid payslip and a missing one', () => {
    expect(holdRefusal(100, { status: 'paid', net: 4452 })).toMatch(/already paid/)
    expect(holdRefusal(100, null)).toMatch(/Generate/)
  })
})
