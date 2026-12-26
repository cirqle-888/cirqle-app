/**
 * The Records tab's CSV: the payslips on screen, and a file name that says
 * which ones they are.
 *
 * Export used to write the month chosen on the Overview tab, whatever the
 * Records tab was showing. With "All Months" on screen and no payslip yet for
 * the Overview's month, seven rows on screen became a file with a header and
 * nothing under it.
 */
import { toCsv } from '@/lib/cashbook/bill'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The Records tab's four filters; 'all' means not filtered. */
export interface RecordsFilter {
  month: string
  year: string
  employeeId: string
  status: string
}

export interface ExportedPayslip {
  employee_id: string
  month: number
  year: number
  base_salary?: number | null
  commission_earned?: number | null
  ownership_earned?: number | null
  adjustment_earned?: number | null
  bonus?: number | null
  advances_deducted?: number | null
  other_deductions?: number | null
  net_salary?: number | null
  status: string
  paid_date?: string | null
}

/** Every column that makes up Net, so each row adds up. */
export const PAYROLL_CSV_HEADER = [
  'Employee', 'CQID', 'Month', 'Year', 'Base Salary', 'Commission', 'Ownership', 'Adjustment', 'Bonus',
  'Advance Deducted', 'Other Deductions', 'Net Salary', 'Status', 'Paid Date',
] as const

/**
 * The file's name, from the filters: "payroll-2026-11.csv" for one month,
 * "payroll-2026.csv" for a year, "payroll-all-months.csv" for everything, with
 * the person and the status added when those are filtered too.
 */
export function recordsFileName(filter: RecordsFilter, cqidOf: (employeeId: string) => string | undefined): string {
  const month = Number(filter.month)
  const hasMonth = filter.month !== 'all' && month >= 1 && month <= 12
  const hasYear = filter.year !== 'all'
  const period = hasYear && hasMonth ? `${filter.year}-${String(month).padStart(2, '0')}`
    : hasYear ? filter.year
    : hasMonth ? MONTHS[month - 1].toLowerCase()
    : 'all-months'
  const parts = ['payroll', period]
  if (filter.employeeId !== 'all') parts.push(cqidOf(filter.employeeId) || 'one-employee')
  if (filter.status !== 'all') parts.push(filter.status)
  // Only what is safe in a file name on every system.
  return `${parts.join('-').replace(/[^A-Za-z0-9._-]+/g, '-')}.csv`
}

/** The payslips as CSV text, one line each, in the order given. */
export function payrollCsv(
  rows: readonly ExportedPayslip[],
  who: (employeeId: string) => { name: string; cqid: string },
): string {
  return toCsv(PAYROLL_CSV_HEADER, rows.map(r => {
    const w = who(r.employee_id)
    return [
      w.name, w.cqid, MONTHS[r.month - 1] ?? r.month, r.year,
      r.base_salary || 0, r.commission_earned || 0, r.ownership_earned || 0, r.adjustment_earned || 0, r.bonus || 0,
      r.advances_deducted || 0, r.other_deductions || 0,
      r.net_salary || 0, r.status, r.paid_date || '',
    ]
  }))
}
