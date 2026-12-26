/**
 * The ONE net-salary formula. Server actions, the draft cron and the payroll
 * screen all call this, so a payslip can never be worked out two ways.
 *
 *   net = base + commission + bonus + ownership + adjustment − advances − other
 *
 * Clamped at 0: a payslip never pays a negative amount.
 */

type Amount = number | null | undefined

export interface NetParts {
  base?: Amount
  commission?: Amount
  bonus?: Amount
  ownership?: Amount
  adjustment?: Amount
  advances?: Amount
  other?: Amount
}

const n = (v: Amount) => Number(v) || 0

/** Net before the clamp at 0 (negative when deductions exceed earnings). */
export function rawNet(p: NetParts): number {
  return n(p.base) + n(p.commission) + n(p.bonus) + n(p.ownership) + n(p.adjustment)
    - n(p.advances) - n(p.other)
}

export function computeNet(p: NetParts): number {
  return Math.max(0, rawNet(p))
}

/**
 * The most a NEW payslip may take off for advances: what it pays before them,
 * from the figures it is created with (base + commission − other deductions).
 *
 * The net is clamped at 0, so a deduction above this takes nothing more from
 * the employee. It only looked recovered, and the advance it closed was never
 * asked for again. Ownership rewards and corrections are left out on purpose:
 * they are worked out after the payslip is created and can change until it is
 * paid. Leaving them out can only leave a little more of an advance pending
 * for the next payslip; it never writes any of it off, and a negative
 * correction the payslip cannot absorb is carried forward by its own rule
 * (carryForwardShortfall in ./adjustments).
 */
export function advanceRoom(p: Pick<NetParts, 'base' | 'commission' | 'other'>): number {
  return Math.max(0, Math.round((n(p.base) + n(p.commission) - n(p.other)) * 100) / 100)
}

/**
 * The payslip Generate would write for someone who has none yet this month:
 * the advance it takes off (never more than `advanceRoom`), what is left
 * pending, and the net.
 *
 * The Overview card and the profile show this before the payslip exists, and
 * Generate saves it. One function for all three: the card used to leave the
 * advance out, so it promised ₹12,000 to someone whose payslip then came to
 * ₹0.
 */
export function draftPayslip(p: {
  base: Amount
  commission: Amount
  ownership?: Amount
  pendingAdvances: Amount
}): { advances: number; advancesLeft: number; net: number } {
  const pending = Math.max(0, n(p.pendingAdvances))
  const advances = Math.min(pending, advanceRoom({ base: p.base, commission: p.commission }))
  return {
    advances,
    advancesLeft: Math.round((pending - advances) * 100) / 100,
    net: computeNet({ base: p.base, commission: p.commission, ownership: p.ownership, advances }),
  }
}

/** The stored columns of a payroll row that make up its net. */
export interface PayrollNetRow {
  base_salary?: Amount
  commission_earned?: Amount
  bonus?: Amount
  ownership_earned?: Amount
  adjustment_earned?: Amount
  advances_deducted?: Amount
  other_deductions?: Amount
}

/**
 * Net of a payroll row, with any live figure (commission, ownership,
 * adjustment) put in place of the stored one.
 */
export function payrollRowNet(
  row: PayrollNetRow,
  live: { commission?: number; ownership?: number; adjustment?: number } = {},
): number {
  return Math.max(0, payrollRowRawNet(row, live))
}

/** payrollRowNet before the clamp at 0. */
export function payrollRowRawNet(
  row: PayrollNetRow,
  live: { commission?: number; ownership?: number; adjustment?: number } = {},
): number {
  return rawNet({
    base: row.base_salary,
    commission: live.commission ?? row.commission_earned,
    bonus: row.bonus,
    ownership: live.ownership ?? row.ownership_earned,
    adjustment: live.adjustment ?? row.adjustment_earned,
    advances: row.advances_deducted,
    other: row.other_deductions,
  })
}
