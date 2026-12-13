/**
 * Finance Engine — client contribution margin (pure).
 *
 * Management-accounting view, NOT a second ledger: the same salary rupee
 * appears in the Company P&L as what was actually paid (opex.salaries) and
 * here as who earned it (attributed labor via contribution_scores). The two
 * views are labeled and never summed together.
 *
 *   margin = invoiced − direct costs − attributed labor
 *
 * Rebilling markup is already inside `invoiced` (the invoice total carries
 * each billed expense at its marked-up price), so it is shown for
 * information only and never added again.
 */

import type { ClientProfitabilityInput, ClientProfitabilityRow } from './types'

const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

export function buildClientProfitability(
  inputs: ClientProfitabilityInput[],
): { rows: ClientProfitabilityRow[]; totals: ClientProfitabilityRow } {
  const rows: ClientProfitabilityRow[] = inputs.map(i => {
    const markup = round2(i.markupRevenueInr ?? 0)
    // invoicedInr is RECOGNISED revenue (see lib/finance/invoice-revenue.ts):
    // already net of discounts, and already excluding what a write-off never
    // paid. Bad debt and discounts are carried alongside for disclosure, never
    // subtracted again — that would double-count them.
    const margin = round2(i.invoicedInr - i.directCostsInr - i.attributedLaborInr)
    return {
      ...i,
      markupRevenueInr: markup,
      badDebtInr: round2(i.badDebtInr ?? 0),
      discountInr: round2(i.discountInr ?? 0),
      contributionMarginInr: margin,
      marginPct: i.invoicedInr > 0 ? Math.round((margin / i.invoicedInr) * 1000) / 10 : 0,
    }
  }).sort((a, b) => b.contributionMarginInr - a.contributionMarginInr)

  const sum = (f: (r: ClientProfitabilityRow) => number) =>
    round2(rows.reduce((s, r) => s + f(r), 0))
  const totals: ClientProfitabilityRow = {
    clientId: '__totals__',
    clientName: 'All clients',
    invoicedInr: sum(r => r.invoicedInr),
    collectedInr: sum(r => r.collectedInr),
    directCostsInr: sum(r => r.directCostsInr),
    attributedLaborInr: sum(r => r.attributedLaborInr),
    markupRevenueInr: sum(r => r.markupRevenueInr),
    badDebtInr: sum(r => r.badDebtInr),
    discountInr: sum(r => r.discountInr),
    contributionMarginInr: sum(r => r.contributionMarginInr),
    marginPct: 0,
  }
  totals.marginPct = totals.invoicedInr > 0
    ? Math.round((totals.contributionMarginInr / totals.invoicedInr) * 1000) / 10
    : 0

  return { rows, totals }
}
