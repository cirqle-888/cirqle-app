import { describe, it, expect } from 'vitest'
import { renderInvoiceHtml, buildInvoiceParts, isIncludedLine } from './render-html'

/**
 * Package-included work on a CLIENT-FACING invoice: asserted against the real
 * rendered HTML, not the helper alone.
 */

const retainer = () => ({
  invoice_number: 'INV-TEST-900',
  issue_date: '2027-01-01',
  currency: 'USD',
  status: 'draft',
  subtotal: 310, discount_amount: 10, total_amount: 300, paid_amount: 0,
  client: { id: 'c1', name: 'Test Client' },
  items: [
    { description: 'Launch Poster', quantity: 1, unit_price: 0, total: 0, line_date: '2026-10-01' },
    { description: 'Short Video', quantity: 1, unit_price: 60, total: 60, line_date: '2026-11-29' },
    { description: 'Festival Poster', quantity: 2, unit_price: 0, total: 0, line_date: '2026-11-28' },
    { description: 'Monthly Content Package — 12 posts', quantity: 1, unit_price: 250, total: 250 },
  ],
})

describe('package-included lines', () => {
  it('never prints a zero price', () => {
    const html = renderInvoiceHtml(retainer(), {})
    expect(html).not.toMatch(/(?<![\d,])0\.00</)
    expect(html).toContain('>Included<')
  })

  it('groups included work after the charged lines, under its own heading', () => {
    const html = renderInvoiceHtml(retainer(), {})
    const heading = html.indexOf('Included in your package')
    expect(heading).toBeGreaterThan(html.indexOf('Short Video'))
    expect(heading).toBeGreaterThan(html.indexOf('Monthly Content Package'))
    expect(heading).toBeLessThan(html.indexOf('Launch Poster'))
    expect(heading).toBeLessThan(html.indexOf('Festival Poster'))
    // quantities, not rows: Festival Poster is two posts
    expect(html).toContain('3 items delivered')
  })

  it('keeps the totals exactly as they were', () => {
    const html = renderInvoiceHtml(retainer(), {})
    expect(html).toContain('310.00')
    expect(html).toContain('300.00')
  })

  it('keeps one itemRow per table row, heading included, for PDF paging', () => {
    const p = buildInvoiceParts(retainer(), {})
    expect(p.itemRows).toHaveLength(5)
    for (const r of p.itemRows) expect(r.match(/<tr/g)).toHaveLength(1)
  })

  it('numbers the included group from 1 again', () => {
    const p = buildInvoiceParts(retainer(), {})
    const num = (r: string) => r.match(/<td[^>]*>(\d+)<\/td>/)?.[1]
    expect(p.itemRows.map(num)).toEqual(['1', '2', undefined, '1', '2'])
  })

  it('adds no heading when every line is charged', () => {
    const inv = retainer()
    inv.items = inv.items.filter(i => i.total > 0)
    expect(renderInvoiceHtml(inv, {})).not.toContain('Included in your package')
  })

  it('treats a stripped (unknown) price as unknown, not included', () => {
    expect(isIncludedLine({ total: 0 })).toBe(true)
    expect(isIncludedLine({})).toBe(false)
    expect(isIncludedLine({ total: null })).toBe(false)
    expect(isIncludedLine({ total: 30 })).toBe(false)
  })
})
