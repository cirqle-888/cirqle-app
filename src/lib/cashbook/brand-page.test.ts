import { describe, it, expect } from 'vitest'
import { activeRowKey, tabGroupFor, canOpenHref } from '@/lib/nav-sections'
import { BOOKS_SPLIT_FROM, entryBrandId, summarize, type BookCtx } from './bill'

const book: BookCtx = { brands: [{ id: 'cw', name: 'Cirqle Works', is_default: true }, { id: 'mem', name: 'Memoura' }], splitFrom: BOOKS_SPLIT_FROM }
const rows = [
  { type: 'outflow', amount_inr: 1160, entry_date: '2026-12-25', brand_id: 'mem' },
  { type: 'outflow', amount_inr: 500, entry_date: '2026-12-25', brand_id: null },
]

describe('Memoura Cash Book page', () => {
  it('is a sidebar row of its own, behind cashbook.view', () => {
    const href = '/dashboard/cashbook/memoura'
    expect(activeRowKey(href)).toBe(href)
    expect(tabGroupFor(href)?.map(i => i.href)).toEqual([href, `${href}/accounts`])
    // Seeing entries does not open the brand's profit.
    expect(canOpenHref(`${href}/accounts`, k => k === 'cashbook.view', false)).toBe(false)
    expect(canOpenHref(`${href}/accounts`, k => k === 'reports.view', false)).toBe(true)
    expect(canOpenHref(href, () => false, false)).toBe(false)
    expect(canOpenHref(href, k => k === 'cashbook.view', false)).toBe(true)
    expect(activeRowKey('/dashboard/cashbook')).toBe('/dashboard/cashbook')
  })

  it('shows only the brand’s entries, which the parent book still counts', () => {
    const own = rows.filter(r => entryBrandId(r, book) === 'mem')
    expect(summarize(own, book).expense).toBe(1160)
    expect(summarize(rows, book).expense).toBe(1660)
  })
})
