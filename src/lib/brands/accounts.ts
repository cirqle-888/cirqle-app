/**
 * One brand's own accounts (pure): profit and loss by month, what the costs
 * were for, money put in and taken out, and what customers still owe.
 *
 * Cash basis, from the Cash Book: the same entries, by the same brand rule
 * (entryBrandId), as the brand's Cash Book page, so the two always agree.
 * Capital, loans and drawings move money but are not profit; they are listed
 * on their own. Shared company costs are not apportioned to the brand.
 */

import { round2 } from '@/lib/calculations/currency'
import { buildCompanyPnl } from '@/lib/finance/pnl'
import type { CompanyPnl, JournalLine } from '@/lib/finance/types'
import { balanceDue, type ShopOrder } from '@/lib/orders/orders'

export interface AccountsBillItem { entryId: string; amount: number; category: string | null; reusable: boolean }
export interface AccountsOrder extends Pick<ShopOrder, 'order_no' | 'customer_name' | 'status' | 'total' | 'amount_paid'> { id: string }

export interface MoneyLine { id: string; date: string; label: string; amountInr: number }

export interface BrandAccounts {
  pnl: CompanyPnl
  salesInr: number
  /** Costs are positive here. */
  directInr: number
  grossInr: number
  runningInr: number
  profitInr: number
  /** Costs by bill-item type, discount taken off; costs without items last. */
  costTypes: { label: string; totalInr: number }[]
  /** The part of the costs that bought tools used again. */
  reusableInr: number
  /** Money put in or taken out, loans left out. */
  moneyIn: MoneyLine[]
  /** Loans, and costs someone paid for the brand: received (+) and paid back (−). */
  loans: MoneyLine[]
  /**
   * Net money per bank account. A cost someone else paid, and the loan that
   * records it, both have no account and cancel out, so what is left under
   * NO_ACCOUNT is money whose account was not filled in.
   */
  byAccount: { label: string; netInr: number }[]
  /** What the brand still has to pay back. */
  toPayBackInr: number
  owed: (AccountsOrder & { dueInr: number })[]
  owedInr: number
}

export const NO_ITEMS = 'No item details'
export const NO_ACCOUNT = 'Bank account not filled in'

export function buildBrandAccounts(input: {
  /** The brand's own lines, transfers left out. */
  lines: JournalLine[]
  months: string[]
  items: AccountsBillItem[]
  orders: AccountsOrder[]
  /** Bank account names by id. */
  bankNames?: ReadonlyMap<string, string>
}): BrandAccounts {
  const months = new Set(input.months)
  const lines = input.lines.filter(l => !l.isTransfer && months.has(l.date.slice(0, 7)))
  const pnl = buildCompanyPnl(lines, { months: input.months })
  const section = (s: string) => pnl.sections.find(x => x.section === s)?.totalInr ?? 0
  // Only when something is there: 0 − 0 must not become −0.
  const cost = (n: number) => (n ? -n : 0)

  const operating = lines.filter(l => l.section !== 'financial' && l.section !== 'excluded')
  const reversed = new Set(operating.map(l => l.reversalOf).filter(Boolean))
  const itemsOf = new Map<string, AccountsBillItem[]>()
  for (const i of input.items) itemsOf.set(i.entryId, [...(itemsOf.get(i.entryId) ?? []), i])
  const types = new Map<string, number>()
  let reusable = 0
  for (const l of operating) {
    // A cost that came back, and the entry that brought it back, cancel out.
    if (l.amountInr >= 0 || l.reversalOf || reversed.has(l.id)) continue
    const paid = -l.amountInr
    const items = itemsOf.get(l.id) ?? []
    const bill = items.reduce((s, i) => s + i.amount, 0)
    if (!(bill > 0)) { types.set(NO_ITEMS, (types.get(NO_ITEMS) ?? 0) + paid); continue }
    for (const i of items) {
      const share = i.amount * (paid / bill)
      types.set(i.category || 'Other', (types.get(i.category || 'Other') ?? 0) + share)
      if (i.reusable) reusable += share
    }
  }

  const moneyLines = (ls: JournalLine[]): MoneyLine[] => ls
    .map(l => ({ id: l.id, date: l.date, label: l.description || l.categoryName || 'Entry', amountInr: l.amountInr }))
    .sort((a, b) => b.date.localeCompare(a.date))
  const isLoan = (l: JournalLine) => !!l.accountCode?.startsWith('financial.loan')
  const loans = moneyLines(lines.filter(isLoan))

  const banks = new Map<string, number>()
  for (const l of lines) {
    const name = l.bankAccountId ? input.bankNames?.get(l.bankAccountId) ?? 'Other account' : NO_ACCOUNT
    banks.set(name, (banks.get(name) ?? 0) + l.amountInr)
  }

  const owed = input.orders.map(o => ({ ...o, dueInr: balanceDue(o) })).filter(o => o.dueInr > 0)
    .sort((a, b) => b.dueInr - a.dueInr)

  return {
    pnl,
    salesInr: section('revenue'),
    directInr: cost(section('cogs')),
    grossInr: round2(section('revenue') + section('cogs')),
    runningInr: cost(round2(section('opex') + section('unclassified'))),
    profitInr: pnl.netTotalInr,
    costTypes: [...types].map(([label, v]) => ({ label, totalInr: round2(v) }))
      .sort((a, b) => Number(a.label === NO_ITEMS) - Number(b.label === NO_ITEMS) || b.totalInr - a.totalInr),
    reusableInr: round2(reusable),
    moneyIn: moneyLines(lines.filter(l => (l.section === 'financial' || l.section === 'excluded') && !isLoan(l))),
    loans,
    byAccount: [...banks].map(([label, v]) => ({ label, netInr: round2(v) })).filter(b => b.netInr !== 0)
      .sort((a, b) => Number(a.label === NO_ACCOUNT) - Number(b.label === NO_ACCOUNT) || a.netInr - b.netInr),
    toPayBackInr: round2(loans.reduce((s, l) => s + l.amountInr, 0)),
    owed,
    owedInr: round2(owed.reduce((s, o) => s + o.dueInr, 0)),
  }
}
