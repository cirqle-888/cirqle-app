/**
 * Holding part of a payslip for later.
 *
 * "Pay everything this month except the ₹1,071 for that one job — I will pay
 * it later." A hold is TWO rows in the adjustment ledger, which already knows
 * how to move money between payslips:
 *
 *   hold:<key>          −amount   rides the payslip it is held from
 *   hold_release:<key>  +amount   waits (breakdown.held = true) until released,
 *                                 then rides the next open payslip
 *
 * So every net-pay calculation in the app, which already adds the payslip's
 * adjustments, handles a hold without knowing about it. Nothing is lost: the
 * two rows always sum to zero, and the waiting half stays listed under "Held"
 * until somebody releases it.
 *
 * The contribution engine and the source month's records are not touched.
 */
import { round2 } from '@/lib/calculations/currency'
import type { SupabaseClient } from '@supabase/supabase-js'

export const HOLD_PREFIX = 'hold:'
export const RELEASE_PREFIX = 'hold_release:'

interface LedgerRow { reason?: string | null; breakdown?: unknown }

const breakdownOf = (row: LedgerRow) => (row.breakdown && typeof row.breakdown === 'object' ? row.breakdown : {}) as { held?: unknown; note?: unknown }

/** The −amount half: taken off the payslip it was held from. */
export const isHoldRow = (row: LedgerRow) => String(row.reason ?? '').startsWith(HOLD_PREFIX)
/** The +amount half, in either state. */
export const isReleaseRow = (row: LedgerRow) => String(row.reason ?? '').startsWith(RELEASE_PREFIX)
/** The +amount half while it is still waiting: no payslip may count it. */
export const isHeld = (row: LedgerRow) => isReleaseRow(row) && breakdownOf(row).held === true
export const holdKeyOf = (row: LedgerRow) => String(row.reason ?? '').split(':')[1] ?? ''
export const holdNoteOf = (row: LedgerRow) => { const n = breakdownOf(row).note; return typeof n === 'string' ? n : '' }

/** Why an amount cannot be held from a payslip, or null when it can. */
export function holdRefusal(amount: number, payslip: { status: string; net: number } | null): string | null {
  if (!payslip) return 'Generate this month\'s payslip first.'
  if (payslip.status === 'paid') return 'This payslip is already paid.'
  if (!Number.isFinite(amount) || amount <= 0) return 'Enter the amount to hold.'
  if (amount > payslip.net + 0.005) return `Only ₹${Math.round(payslip.net).toLocaleString('en-IN')} is payable on this payslip.`
  return null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>

/** Write the two halves. The payslip's figures are refreshed by the caller. */
export async function createHold(db: Db, input: {
  employeeId: string; month: number; year: number; amount: number; note: string; actorId: string | null
}): Promise<{ ok: true; key: string } | { ok: false; error: string }> {
  const key = crypto.randomUUID()
  const amount = round2(input.amount)
  const common = {
    employee_id: input.employeeId, source_month: input.month, source_year: input.year,
    detected_at: new Date().toISOString(),
  }
  const detail = { kind: 'hold', key, note: input.note.trim().slice(0, 200), heldBy: input.actorId }
  const { error } = await db.from('payroll_adjustments').insert([
    { ...common, amount_inr: -amount, reason: `${HOLD_PREFIX}${key}`, breakdown: detail },
    { ...common, amount_inr: amount, reason: `${RELEASE_PREFIX}${key}`, breakdown: { ...detail, held: true } },
  ])
  return error ? { ok: false, error: error.message } : { ok: true, key }
}

/**
 * Let a held amount go.
 *
 * Its payslip not paid yet → the hold is simply removed (both halves), and the
 * payslip pays in full again. Already paid without it → the waiting half is
 * freed and rides the employee's next open payslip.
 */
export async function releaseHold(db: Db, key: string): Promise<
  { ok: true; outcome: 'removed' | 'released'; employeeId: string } | { ok: false; error: string }
> {
  const { data, error } = await db.from('payroll_adjustments')
    .select('id, employee_id, reason, breakdown, settled_at')
    .in('reason', [`${HOLD_PREFIX}${key}`, `${RELEASE_PREFIX}${key}`])
  if (error) return { ok: false, error: error.message }
  const rows = (data ?? []) as { id: string; employee_id: string; reason: string; breakdown: unknown; settled_at: string | null }[]
  const hold = rows.find(isHoldRow)
  const release = rows.find(isReleaseRow)
  if (!release) return { ok: false, error: 'This hold no longer exists.' }
  if (!isHeld(release)) return { ok: false, error: 'This amount was already released.' }

  if (hold && !hold.settled_at) {
    const { error: del } = await db.from('payroll_adjustments').delete().in('id', [hold.id, release.id]).is('settled_at', null)
    return del ? { ok: false, error: del.message } : { ok: true, outcome: 'removed', employeeId: release.employee_id }
  }
  const { error: upd } = await db.from('payroll_adjustments')
    .update({ breakdown: { ...(release.breakdown as object), held: false, releasedAt: new Date().toISOString() } })
    .eq('id', release.id).is('settled_at', null)
  return upd ? { ok: false, error: upd.message } : { ok: true, outcome: 'released', employeeId: release.employee_id }
}
