// Pure — safe to import from client components.

export interface PayslipKey { month: number; year: number; status: string }

/**
 * Outstanding corrections belong to exactly ONE payslip: the employee's
 * earliest pending payslip AFTER their last paid month.
 *
 * Previously every pending payslip that was recalculated or generated took the
 * whole pending total, so with several pending payslips (old unpaid months,
 * a multi-month Bulk Generate) one −₹291 could be deducted more than once.
 *
 *   Undo September          → last paid is August → September carries them
 *   correction found later  → September paid      → October carries them
 *   stale 2025 pending rows → before a later paid month → never chosen
 *
 * null when no such payslip exists yet — they wait for the next one.
 */
export function pickAdjustmentTarget(payslips: PayslipKey[]): { month: number; year: number } | null {
  const idx = (p: { month: number; year: number }) => p.year * 12 + p.month
  const lastPaid = Math.max(-Infinity, ...payslips.filter(p => p.status === 'paid').map(idx))
  const candidates = payslips.filter(p => p.status !== 'paid' && idx(p) > lastPaid).sort((a, b) => idx(a) - idx(b))
  return candidates.length ? { month: candidates[0].month, year: candidates[0].year } : null
}
