/**
 * Centralized field-stripping helpers for financial visibility.
 *
 * RULE OF THUMB
 * --------------
 * If a designation lacks the matching `*.view_amounts` / `view_earnings` /
 * `view_pricing` permission, the corresponding ₹ field MUST be removed from
 * the payload BEFORE it leaves the server. UI-only hiding is not sufficient:
 * the field would still appear in the RSC stream, network responses, and
 * React DevTools state.
 *
 * Every server page that loads financial data should funnel its raw query
 * results through the appropriate strip* helper here, parameterised by a
 * boolean `canView`. This keeps the truth in one file and makes audits cheap.
 */

import { PERMS } from './keys'
import type { CurrentUser } from './check'

// ─────────────────────────────────────────────────────────────────────────────
// Permission check entrypoints
// ─────────────────────────────────────────────────────────────────────────────

/**
 * True if the user is an admin or holds the named permission.
 *
 * No user means no amounts. loadCurrentUser() returns null when the employees
 * read fails (a timeout, say) while the middleware's own check has already let
 * the page render, so a null here must hide money, not show all of it.
 */
export function userCanSee(user: CurrentUser | null, perm: string): boolean {
  if (!user) return false
  if (user.isArchived) return false
  if (user.isAdmin) return true
  return user.permissions.has(perm)
}

/** Bundle of all financial-visibility flags computed once per request. */
export interface FinancialVisibility {
  tasksPricing:         boolean
  /** Summed ₹ across a group of tasks (a day's worth), not one task's own amount. */
  tasksTotals:          boolean
  contributionEarnings: boolean
  payrollAmounts:       boolean
  billingAmounts:       boolean
  /** Portfolio aggregates: total outstanding / overdue / draft value. */
  billingTotals:        boolean
  billingLinePricing:   boolean
  cashbookAmounts:      boolean
  /** Inflow/Outflow/Net/FX summary cards, and the Accounts tab's balances. */
  cashbookTotals:       boolean
}

export function financialVisibility(user: CurrentUser | null): FinancialVisibility {
  return {
    tasksPricing:         userCanSee(user, PERMS.TASKS_VIEW_PRICING),
    tasksTotals:          userCanSee(user, PERMS.TASKS_VIEW_TOTALS),
    contributionEarnings: userCanSee(user, PERMS.CONTRIBUTIONS_VIEW_EARNINGS),
    payrollAmounts:       userCanSee(user, PERMS.PAYROLL_VIEW_AMOUNTS),
    billingAmounts:       userCanSee(user, PERMS.BILLING_VIEW_AMOUNTS),
    billingTotals:        userCanSee(user, PERMS.BILLING_VIEW_TOTALS),
    billingLinePricing:   userCanSee(user, PERMS.BILLING_VIEW_LINE_PRICING),
    cashbookAmounts:      userCanSee(user, PERMS.CASHBOOK_VIEW_AMOUNTS),
    cashbookTotals:       userCanSee(user, PERMS.CASHBOOK_VIEW_TOTALS),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Module-specific strippers
//
// Each takes a row (or array of rows) plus the visibility flag and returns a
// shape with the ₹ fields removed when the flag is false. The original input
// is never mutated; callers can safely pass server query results directly.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Every task column that carries or implies money. `billing_snapshot` holds the
 * line prices a parameter-driven task was billed at, `work_value*` is the
 * rupee value of package / complimentary work, and `billing_rule` is the
 * derived-billing percentage — all three used to slip through.
 */
export const TASK_PRICING_FIELDS = [
  'billing_amount', 'billing_amount_inr', 'currency', 'loss_amount',
  'billing_mode', 'billing_percent', 'billing_override', 'is_billable', 'honor_contributions',
  'billing_snapshot', 'billing_exchange_rate', 'billing_rule', 'bill_as_extra', 'no_charge_reason',
  'work_value', 'work_value_inr', 'work_value_currency',
] as const

/** Tasks: every field in TASK_PRICING_FIELDS. */
export function stripTaskPricing<T extends Record<string, any>>(task: T, canView: boolean): T {
  if (canView || task == null) return task
  const rest: Record<string, unknown> = { ...task }
  for (const k of TASK_PRICING_FIELDS) delete rest[k]
  return rest as T
}
export function stripTaskListPricing<T extends Record<string, any>>(tasks: T[], canView: boolean): T[] {
  if (canView) return tasks
  return tasks.map(t => stripTaskPricing(t, false))
}

/** Contribution scores: earnings_inr */
export function stripScoreEarnings<T extends Record<string, any>>(score: T, canView: boolean): T {
  if (canView || score == null) return score
  const { earnings_inr, ...rest } = score
  void earnings_inr
  return rest as T
}
export function stripScoreListEarnings<T extends Record<string, any>>(scores: T[], canView: boolean): T[] {
  if (canView) return scores
  return scores.map(s => stripScoreEarnings(s, false))
}

/**
 * Payroll rows: base_salary / commission_earned / net_salary plus typical
 * companion fields used by the payroll page (gross, deductions_total, etc.
 * if present).
 */
export function stripPayrollAmounts<T extends Record<string, any>>(row: T, canView: boolean): T {
  if (canView || row == null) return row
  const {
    base_salary, commission_earned, net_salary, gross_salary,
    deductions_total, advances_total, credits_total, paid_amount,
    // Earnings components added by the Financial Core / Ownership Platform.
    // Every money column on payroll must be listed here — one omission and
    // the amount reaches a viewer who is not allowed to see pay.
    adjustment_earned, ownership_earned, bonus,
    advances_deducted, other_deductions,
    ...rest
  } = row
  void base_salary; void commission_earned; void net_salary; void gross_salary
  void deductions_total; void advances_total; void credits_total; void paid_amount
  void adjustment_earned; void ownership_earned; void bonus
  // advances_deducted / other_deductions are the columns the table really has.
  // The three *_total names above do not exist on it, so this function read as
  // thorough while every actual deduction amount reached the browser — for 12
  // of 13 roles, Finance Controller and Accountant among them.
  void advances_deducted; void other_deductions
  return rest as T
}
export function stripPayrollListAmounts<T extends Record<string, any>>(rows: T[], canView: boolean): T[] {
  if (canView) return rows
  return rows.map(r => stripPayrollAmounts(r, false))
}

/** Generic single-amount row: salary_advances, credit_ledger, deductions. */
export function stripAmountRow<T extends Record<string, any>>(row: T, canView: boolean): T {
  if (canView || row == null) return row
  const { amount, ...rest } = row
  void amount
  return rest as T
}
export function stripAmountList<T extends Record<string, any>>(rows: T[], canView: boolean): T[] {
  if (canView) return rows
  return rows.map(r => stripAmountRow(r, false))
}

/** Invoices: total_amount / paid_amount + nested items + payments + tasks billing fields. */
export function stripInvoiceAmounts<T extends Record<string, any>>(
  invoice: T,
  flags: { amounts: boolean; linePricing: boolean },
): T {
  if (invoice == null) return invoice
  if (flags.amounts && flags.linePricing) return invoice
  const out: any = { ...invoice }
  if (!flags.amounts) {
    delete out.total_amount
    delete out.paid_amount
    delete out.total_amount_inr
    delete out.paid_amount_inr
    delete out.subtotal
    delete out.tax_amount
    delete out.discount_amount
    // Carried-forward balance is money owed, and it prints on the invoice.
    delete out.previous_balance
    if (Array.isArray(out.payments)) {
      out.payments = out.payments.map((p: any) => {
        const { amount, amount_inr, ...rest } = p
        void amount; void amount_inr
        return rest
      })
    }
  }
  if (!flags.linePricing) {
    if (Array.isArray(out.items)) {
      out.items = out.items.map((it: any) => {
        // `total` is the column that actually exists. `amount` and
        // `line_total` never have — they were removed here for years while the
        // real per-line figure went straight through, which is exactly what
        // billing.view_line_pricing exists to hide. The dead names are kept so
        // an older row shape cannot slip past.
        const { amount, unit_price, line_total, total, ...rest } = it
        void amount; void unit_price; void line_total; void total
        // task nested join may carry billing_amount_inr — strip that too
        if (rest.task) rest.task = stripTaskPricing(rest.task, false)
        return rest
      })
    }
  }
  return out as T
}
export function stripInvoiceList<T extends Record<string, any>>(
  invoices: T[],
  flags: { amounts: boolean; linePricing: boolean },
): T[] {
  if (flags.amounts && flags.linePricing) return invoices
  return invoices.map(i => stripInvoiceAmounts(i, flags))
}

/**
 * Cashbook entries: amount + amount_inr + nested invoice/payroll allocation
 * totals.
 */
export function stripCashbookAmounts<T extends Record<string, any>>(
  entry: T,
  canView: boolean,
  /**
   * Salary is a SEPARATE axis from cashbook amounts. An entry that pays a
   * payslip carries that payslip's net_salary on its join, and it used to ride
   * on `canView` alone — so anyone holding cashbook.view_amounts read every
   * allocated salary even where payroll.view_amounts was deliberately withheld.
   * Defaults to `canView`, so existing two-argument callers are unchanged.
   */
  canViewSalary: boolean = canView,
): T {
  if ((canView && canViewSalary) || entry == null) return entry
  const out: any = { ...entry }

  if (!canView) {
    delete out.amount
    delete out.amount_inr
    // The rebill cushion IS the margin on a client cost. Someone who may not
    // see what was spent must not see what it is marked up by.
    delete out.markup_value
    delete out.markup_amount
    // Bill total and discount are the same money as the amount.
    delete out.bill_amount
    delete out.discount
    if (Array.isArray(out.allocations)) {
      out.allocations = out.allocations.map((a: any) => {
        const { allocated_amount, ...rest } = a
        void allocated_amount
        if (rest.invoice) {
          const { total_amount, paid_amount, ...irest } = rest.invoice
          void total_amount; void paid_amount
          rest.invoice = irest
        }
        return rest
      })
    }
    if (Array.isArray(out.employee_splits)) {
      out.employee_splits = out.employee_splits.map((s: any) => {
        const { amount, amount_inr, ...rest } = s
        void amount; void amount_inr
        return rest
      })
    }
  }

  // Payroll allocations: the allocated figure follows cashbook visibility, the
  // salary behind it follows payroll visibility.
  if ((!canView || !canViewSalary) && Array.isArray(out.payroll_allocations)) {
    out.payroll_allocations = out.payroll_allocations.map((a: any) => {
      const { allocated_amount, ...rest } = a
      if (canView) rest.allocated_amount = allocated_amount
      if (!canViewSalary && rest.payroll) {
        const { net_salary, ...prest } = rest.payroll
        void net_salary
        rest.payroll = prest
      }
      return rest
    })
  }

  return out as T
}
/**
 * The category every payroll payslip's auto-created outflow entry carries
 * (payroll/actions.ts writes it directly), and the same one staff pick by
 * hand for a manual salary adjustment or advance. It is how a "Salary" entry
 * is recognised — there is no separate `entry_type` column.
 */
const SALARY_CATEGORY_NAME = 'Salary'

/**
 * Money paid to or taken back from a PERSON rather than spent on the business:
 * credit lent to staff and its return, profit-share payouts, and the owner's
 * own withdrawals. As personal as a salary, and hidden on the same axis
 * (decided 2026-10-24: a billing/accounts role sees every other figure, but
 * not what any employee was paid or lent).
 */
const PERSONAL_PAYMENT_ACCOUNTS = new Set([
  'opex.salaries',
  'financial.credit_given',
  'financial.credit_return',
  'excluded.profit_distribution',
  'excluded.owner_drawings',
  'excluded.capital_withdrawal',
])

/**
 * A cashbook entry that pays, lends to, or settles with an employee — salary
 * (by category or a live payroll link), credit given or returned, a profit
 * share payout, or an owner withdrawal.
 *
 * Whoever cannot see payroll amounts must not see these entries AT ALL, not
 * see them with the ₹ figure blanked out. "Salary — CQID004 — July 2026"
 * names a colleague and the fact they were paid that month; a masked amount
 * does nothing to hide that. The description IS the leak.
 */
export function isSalaryCashbookEntry(
  entry: { category?: { name?: string | null; account_code?: string | null } | null; payroll_allocations?: { deleted_at?: string | null }[] | null } | null | undefined,
): boolean {
  if (!entry) return false
  if (entry.category?.name === SALARY_CATEGORY_NAME) return true
  if (entry.category?.account_code && PERSONAL_PAYMENT_ACCOUNTS.has(entry.category.account_code)) return true
  const allocs = entry.payroll_allocations
  return Array.isArray(allocs) && allocs.some(a => !a?.deleted_at)
}

export function stripCashbookList<T extends Record<string, any>>(
  entries: T[],
  canView: boolean,
  canViewSalary: boolean = canView,
): T[] {
  // Salary entries are REMOVED, not masked — see isSalaryCashbookEntry. This
  // runs before the amounts check below: someone who can see every other
  // entry's ₹ figure (cashbook.view_amounts) but not payroll's must still
  // never see this row, not even with its amount blanked.
  const visible = canViewSalary ? entries : entries.filter(e => !isSalaryCashbookEntry(e))
  if (canView && canViewSalary) return visible
  return visible.map(e => stripCashbookAmounts(e, canView, canViewSalary))
}

/** Client-service pricing rows. Always admin-or-permitted to see. */
export function stripPricingMatrix<T extends Record<string, any>>(rows: T[], canView: boolean): T[] {
  if (canView) return rows
  return [] // pricing matrix is meaningless without amounts; suppress entirely
}
