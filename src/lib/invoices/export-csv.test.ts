import { describe, expect, it } from 'vitest'
import { allInvoicesCsv, selectedInvoicesCsv } from './export-csv'

const rows = [
  { invoice_number: 'INV-2612-901', client: { name: 'Alpha Traders' }, status: 'sent', issue_date: '2026-12-01', due_date: '2026-12-16', currency: 'INR', subtotal: 25000, discount_amount: 0, tax_amount: 0, total_amount: 25000, paid_amount: 0 },
  { invoice_number: 'INV-2612-902', client: { name: '=HYPERLINK("http://example.test","Beta Foods")' }, status: 'partial', issue_date: '2026-12-01', due_date: '2026-12-31', currency: 'INR', subtotal: 40000, discount_amount: 0, tax_amount: 0, total_amount: 40000, paid_amount: 15000 },
  { invoice_number: 'INV-2612-903', client: { name: 'Gamma, Studio "Films"' }, status: 'sent', issue_date: '2026-12-01', due_date: null, currency: 'USD', subtotal: 500, discount_amount: 0, tax_amount: 0, total_amount: 500, paid_amount: 0 },
]
/** The file as a spreadsheet reads it: rows of cells, quotes undone. */
function parse(csv: string): string[][] {
  const out: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  const text = csv.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\r') { /* part of the line end */ }
    else if (ch === '\n') { row.push(cell); out.push(row); row = []; cell = '' }
    else cell += ch
  }
  return out
}

describe('the invoice CSV files', () => {
  it('writes one line per invoice under the header, starting with a byte-order mark', () => {
    const csv = allInvoicesCsv(rows)
    expect(csv.charCodeAt(0)).toBe(0xFEFF)
    const table = parse(csv)
    expect(table).toHaveLength(4)
    expect(table[0]).toEqual(['Invoice #', 'Client', 'Status', 'Issue Date', 'Due Date', 'Currency', 'Subtotal', 'Discount', 'Tax', 'Total', 'Paid', 'Balance'])
    expect(table[1]).toEqual(['INV-2612-901', 'Alpha Traders', 'sent', '2026-12-01', '2026-12-16', 'INR', '25000.00', '0.00', '0.00', '25000.00', '0.00', '25000.00'])
    expect(table[2].slice(-3)).toEqual(['40000.00', '15000.00', '25000.00'])
  })

  it('writes a name that begins a formula as text', () => {
    for (const csv of [allInvoicesCsv(rows), selectedInvoicesCsv(rows)]) {
      const name = parse(csv)[2][1]
      expect(name.startsWith("'=")).toBe(true)
      expect(name).toContain('Beta Foods')
    }
  })

  it('keeps a name with a comma and quotes in one cell', () => {
    expect(parse(allInvoicesCsv(rows))[3][1]).toBe('Gamma, Studio "Films"')
    expect(parse(selectedInvoicesCsv(rows))[3][1]).toBe('Gamma, Studio "Films"')
  })

  it('writes the ticked rows with the status as the screen names it and plain numbers', () => {
    const table = parse(selectedInvoicesCsv(rows))
    expect(table[0]).toEqual(['Invoice #', 'Client', 'Issue Date', 'Due Date', 'Status', 'Total', 'Paid', 'Balance', 'Currency'])
    expect(table[2]).toEqual(['INV-2612-902', expect.any(String), '2026-12-01', '2026-12-31', 'Partial', '40000', '15000', '25000', 'INR'])
    expect(table[3].slice(3)).toEqual(['', 'Sent', '500', '0', '500', 'USD'])
  })

  it('never writes a balance below zero and reads a missing amount as zero', () => {
    const csv = allInvoicesCsv([{ invoice_number: 'INV-1', status: 'paid', total_amount: 100, paid_amount: 120 }, { invoice_number: 'INV-2', status: 'draft' }])
    const table = parse(csv)
    expect(table[1].slice(-3)).toEqual(['100.00', '120.00', '0.00'])
    expect(table[2].slice(5)).toEqual(['INR', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00'])
  })
})
