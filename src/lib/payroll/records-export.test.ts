/**
 * Records → Export CSV writes the payslips on screen.
 *
 * It used to write the month chosen on the Overview tab. With "All Months" on
 * the Records tab and no payslip yet for the Overview's month, seven rows on
 * screen became a file named after that month with a header and nothing else.
 * The Payroll screen now passes its filtered rows and filters here; these
 * tests hold the file to them.
 */
import { describe, expect, it } from 'vitest'
import { PAYROLL_CSV_HEADER, payrollCsv, recordsFileName, type ExportedPayslip, type RecordsFilter } from './records-export'

const all: RecordsFilter = { month: 'all', year: 'all', employeeId: 'all', status: 'all' }
const cqid = (id: string) => ({ 'emp-1': 'CQID901', 'emp-4': 'CQID904' } as Record<string, string>)[id]

const slip = (over: Partial<ExportedPayslip> = {}): ExportedPayslip => ({
  employee_id: 'emp-4', month: 11, year: 2026, base_salary: 15000, commission_earned: 500,
  ownership_earned: 2000, adjustment_earned: 0, bonus: 0, advances_deducted: 0, other_deductions: 0,
  net_salary: 17500, status: 'paid', paid_date: '2026-11-30', ...over,
})
const who = (id: string) => ({ name: id === 'emp-4' ? 'Made-up Person' : 'Other Person', cqid: cqid(id) ?? '' })

/** One CSV line read back the way a spreadsheet reads it: quoted cells, doubled quotes. */
function cells(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out
}

describe('the file name says which payslips are in it', () => {
  it('names every month when nothing is filtered', () => {
    expect(recordsFileName(all, cqid)).toBe('payroll-all-months.csv')
  })

  it('names the month and year when both are chosen', () => {
    expect(recordsFileName({ ...all, month: '11', year: '2026' }, cqid)).toBe('payroll-2026-11.csv')
    expect(recordsFileName({ ...all, month: '3', year: '2025' }, cqid)).toBe('payroll-2025-03.csv')
  })

  it('names the year alone, or the month alone across years', () => {
    expect(recordsFileName({ ...all, year: '2026' }, cqid)).toBe('payroll-2026.csv')
    expect(recordsFileName({ ...all, month: '11' }, cqid)).toBe('payroll-nov.csv')
  })

  it('adds the person by CQID and the status when those are filtered', () => {
    expect(recordsFileName({ month: '11', year: '2026', employeeId: 'emp-4', status: 'pending' }, cqid))
      .toBe('payroll-2026-11-CQID904-pending.csv')
    // Someone the list no longer knows still gets a file, without a name in it.
    expect(recordsFileName({ ...all, employeeId: 'gone' }, cqid)).toBe('payroll-all-months-one-employee.csv')
  })

  it('never puts a character in the name that a file system would refuse', () => {
    const name = recordsFileName({ ...all, year: '20/26', status: 'on hold?' }, cqid)
    expect(name).toMatch(/^[A-Za-z0-9._-]+\.csv$/)
  })
})

describe('the rows are the payslips it was given', () => {
  it('writes one line per payslip, in the order given, under the header', () => {
    const csv = payrollCsv([
      slip(),
      slip({ employee_id: 'emp-1', month: 10, net_salary: 20000, base_salary: 20000, commission_earned: 0, ownership_earned: 0, status: 'pending', paid_date: null }),
    ], who)
    const lines = csv.trim().split(/\r?\n/)
    expect(lines).toHaveLength(3)
    expect(cells(lines[0])).toEqual([...PAYROLL_CSV_HEADER])
    expect(cells(lines[1]).slice(0, 4)).toEqual(['Made-up Person', 'CQID904', 'Nov', '2026'])
    expect(cells(lines[2]).slice(0, 4)).toEqual(['Other Person', 'CQID901', 'Oct', '2026'])
    expect(cells(lines[2]).slice(-2)).toEqual(['pending', ''])
  })

  it('no payslips is a header and nothing else, not an error', () => {
    expect(payrollCsv([], who).trim().split(/\r?\n/)).toHaveLength(1)
  })

  it('carries every figure that makes up Net, so a row adds up', () => {
    const csv = payrollCsv([slip({
      base_salary: 15000, commission_earned: 500, ownership_earned: 2000, adjustment_earned: -300, bonus: 1000,
      advances_deducted: 2500, other_deductions: 200, net_salary: 15500,
    })], who)
    const [header, row] = csv.trim().split(/\r?\n/).map(cells)
    const at = (name: string) => Number(row[header.indexOf(name)])
    expect(at('Base Salary') + at('Commission') + at('Ownership') + at('Adjustment') + at('Bonus')
      - at('Advance Deducted') - at('Other Deductions')).toBe(at('Net Salary'))
    // The old file had no Ownership, Adjustment or Bonus column: this row read 15,500 from 15,000 + 500 − 2,700.
    expect(header).toEqual(expect.arrayContaining(['Ownership', 'Adjustment', 'Bonus']))
  })

  it('a name with a comma or a quote stays in its own cell', () => {
    const csv = payrollCsv([slip()], () => ({ name: 'Person, "The" One', cqid: 'CQID904' }))
    const line = csv.trim().split(/\r?\n/)[1]
    const row = cells(line)
    expect(row).toHaveLength(PAYROLL_CSV_HEADER.length)
    expect(row[0]).toBe('Person, "The" One')
    // On the wire the quote is doubled; the old export wrote it bare and the row broke there.
    expect(line.startsWith('"Person, ""The"" One",')).toBe(true)
  })

  it('a name that starts like a formula is not run by a spreadsheet', () => {
    const csv = payrollCsv([slip()], () => ({ name: '=HYPERLINK("http://example.invalid")', cqid: 'CQID904' }))
    const first = cells(csv.trim().split(/\r?\n/)[1])[0]
    expect(first.startsWith('=')).toBe(false)
    expect(first).toContain('HYPERLINK')
  })
})
