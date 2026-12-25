import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildBrandAccounts, NO_ACCOUNT, NO_ITEMS } from './accounts'
import type { JournalLine } from '@/lib/finance/types'
import { AccountsView } from '@/app/(dashboard)/dashboard/cashbook/memoura/accounts/accounts-view'

const line = (id: string, amountInr: number, section: JournalLine['section'], o: Partial<JournalLine> = {}): JournalLine => ({
  id, date: '2026-12-10', scope: 'company', section, accountCode: `${section}.x`, categoryId: 'c', categoryName: 'Cat', clientId: null,
  employeeId: null, bankAccountId: null, amountInr, description: null, isTransfer: false, reversalOf: null, ...o,
})

const accounts = buildBrandAccounts({
  months: ['2026-12', '2027-01'],
  lines: [
    line('sale', 1899, 'revenue', { bankAccountId: 'b1' }),
    line('bill', -900, 'cogs'),
    line('ads', -300, 'opex', { date: '2027-01-05', bankAccountId: 'b1' }),
    line('capital', 5000, 'financial'),
    line('lent', 1160, 'financial', { accountCode: 'financial.loan_received' }),
    line('repaid', -500, 'financial', { accountCode: 'financial.loan_repaid', date: '2026-12-20' }),
    line('bad', -400, 'opex'), line('back', 400, 'opex', { reversalOf: 'bad' }),
    line('move', -700, null, { isTransfer: true }),
  ],
  // ₹1,000 of items, ₹900 paid: the discount comes off each item.
  items: [
    { entryId: 'bill', amount: 600, category: 'Materials', reusable: false },
    { entryId: 'bill', amount: 400, category: 'Equipment', reusable: true },
  ],
  bankNames: new Map([['b1', 'Bank One']]),
  orders: [
    { id: '1', order_no: 'M-1', customer_name: 'Example A', status: 'printing', total: 1499, amount_paid: 750 },
    { id: '2', order_no: 'M-2', customer_name: 'Example B', status: 'cancelled', total: 999, amount_paid: 0 },
  ],
})

describe('buildBrandAccounts', () => {
  it('takes costs off income; capital and transfers are not profit', () => {
    expect(accounts).toMatchObject({ salesInr: 1899, directInr: 900, grossInr: 999, runningInr: 300, profitInr: 699 })
    expect(accounts.pnl.netByMonth).toEqual({ '2026-12': 999, '2027-01': -300 })
    expect(accounts.moneyIn.map(m => m.amountInr)).toEqual([5000])
  })

  it('splits costs by item type, after discount, and they add up to the costs', () => {
    expect(accounts.costTypes).toEqual([
      { label: 'Materials', totalInr: 540 }, { label: 'Equipment', totalInr: 360 }, { label: NO_ITEMS, totalInr: 300 },
    ])
    expect(accounts.reusableInr).toBe(360)
  })

  it('keeps what must be paid back apart from profit and from investment', () => {
    expect(accounts.loans.map(l => l.amountInr)).toEqual([-500, 1160])
    expect(accounts.toPayBackInr).toBe(660)
  })

  it('nets money by bank account, with the unfilled ones last', () => {
    expect(accounts.byAccount).toEqual([{ label: 'Bank One', netInr: 1599 }, { label: NO_ACCOUNT, netInr: 4760 }])
  })

  it('lists only orders with a balance', () => {
    expect(accounts.owed.map(o => o.order_no)).toEqual(['M-1'])
    expect(accounts.owedInr).toBe(749)
  })

  it('renders the statement', () => {
    const html = renderToStaticMarkup(createElement(AccountsView, { accounts, brandName: 'Memoura', since: '1 Dec 2026' }))
    expect(html).toContain('₹699.00')
    expect(html).toContain('−₹300.00')
    expect(html).toContain('Example A')
    expect(html).toContain('To pay back: ₹660.00')
  })
})
