/**
 * Finance sync — what a personal finance-app entry means for the cash book.
 *
 * Farooq keeps his own money in a separate app (umarulfarooqvv-fin/finance-app).
 * Three kinds of entry there are really Cirqle's business, and the finance app
 * sends them here (POST /api/finance-sync):
 *
 *   paid_for_cirqle     he paid a Cirqle cost from his own card or bank
 *                       (remarks say "Cirqle"). The cost is Cirqle's, so it is
 *                       an expense in the real category — and Cirqle now owes
 *                       him, so it also settles his credit balance
 *                       (credit_ledger 'returned'). No Cirqle bank moved.
 *
 *   cirqle_paid_for_me  a Cirqle account paid for him (method "Cirqle" in the
 *                       finance app — usually a card bill through CRED). Money
 *                       left a Cirqle bank for the owner: a Credit Given to
 *                       him (credit_ledger 'given').
 *
 *   credit_to_cirqle    he moved his own money into Cirqle (a Credit Given in
 *                       the finance app whose remarks say "Cirqle"). It
 *                       arrives in a Cirqle bank as a Credit Return.
 *
 * His balance on the Credits tab is therefore always given − returned: above
 * zero he owes Cirqle, below zero Cirqle owes him.
 *
 * Pure: no database, no clock. `apply.ts` does the writing.
 */

export type FinanceSyncKind = 'paid_for_cirqle' | 'cirqle_paid_for_me' | 'credit_to_cirqle'
export const FINANCE_SYNC_KINDS: readonly FinanceSyncKind[] = ['paid_for_cirqle', 'cirqle_paid_for_me', 'credit_to_cirqle']

/** One entry as the finance app sends it. */
export interface FinanceItem {
  /** The finance app's transaction id. The idempotency key. */
  id: string
  kind: FinanceSyncKind
  /** YYYY-MM-DD, IST. */
  date: string
  /** INR, positive. */
  amount: number
  remarks?: string | null
  /** How it was paid in the finance app: a card name, a bank, "Cirqle". */
  method?: string | null
  /** The finance app's own category. Personal, so only used in the text. */
  category?: string | null
  /**
   * An instalment. The finance app splits one EMI into principal, surcharge
   * and tax rows and sends their sum; the card's bill, which is what the cash
   * book records, can carry a little more (a tax row left blank), so a match
   * may be up to EMI_TOLERANCE above it.
   */
  emi?: boolean
}

export const CREDIT_GIVEN_CODE = 'financial.credit_given'
export const CREDIT_RETURN_CODE = 'financial.credit_return'

export interface PlannedEntry {
  type: 'inflow' | 'outflow'
  /** cashbook_categories.account_code; null = left for review in the Cash Book. */
  accountCode: string | null
  description: string
  /** Who actually paid — shown on the entry's bill details. */
  paidVia: string | null
  /**
   * false for paid_for_cirqle: no Cirqle bank moved, so the entry carries no
   * bank and stays out of every bank balance.
   */
  usesBank: boolean
  /** A bank named in the remarks ("hdfc", "kotak"), matched by name. */
  bankHint: string | null
  /** The owner is the person on the entry for the two credit kinds. */
  ownerOnEntry: boolean
}

export interface PlannedCredit {
  direction: 'given' | 'returned'
  notes: string
}

export interface FinancePlan {
  entry: PlannedEntry
  credit: PlannedCredit
}

/** Why an item cannot be synced, or null when it can. */
export function invalidReason(item: Partial<FinanceItem> | null | undefined): string | null {
  if (!item || typeof item !== 'object') return 'Not an entry.'
  if (typeof item.id !== 'string' || !item.id.trim() || item.id.length > 200) return 'Missing id.'
  if (!FINANCE_SYNC_KINDS.includes(item.kind as FinanceSyncKind)) return `Unknown kind "${String(item.kind)}".`
  if (typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !validDay(item.date)) return 'Date must be YYYY-MM-DD.'
  const amount = Number(item.amount)
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e8) return 'Amount must be a positive number.'
  return null
}

function validDay(d: string): boolean {
  const [y, m, day] = d.split('-').map(Number)
  if (m < 1 || m > 12 || day < 1) return false
  return day <= new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** INR rounded to the paisa, once. */
export const round2 = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100

/**
 * The remarks as a description: the finance app's tags taken out.
 * "(Cirqle)" says which business, "[Banglore Trip]" an occasion — neither
 * belongs in Cirqle's cash book text.
 */
export function cleanRemarks(remarks: string | null | undefined): string {
  return (remarks ?? '')
    .replace(/\(\s*cirqle\s*\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\bcirqle\b\s*[:\-–]?/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.\-–:]+|[\s,\-–:]+$/g, '')
    .trim()
}

/**
 * The expense category for a Cirqle cost, read from its words. Unsure → null,
 * which the Cash Book shows as incomplete so a person picks one. A wrong
 * guess would be worse than a blank: it moves money between P&L lines
 * without anyone noticing.
 */
const CATEGORY_RULES: { code: string; words: RegExp }[] = [
  { code: 'opex.bank_fees', words: /\b(surcharge|processing\s*fee|late\s*fee|interest|bank\s*charges?)\b/i },
  { code: 'opex.software', words: /\b(domain|hosting|workspace|claude|chat\s*gpt|openai|figma|adobe|canva|vercel|github|icloud|subscription|zoho|notion|capcut|envato|freepik|supabase|godaddy|hostinger|razorpay|google\s*one)\b/i },
  { code: 'cogs.ad_spend', words: /\b(meta|facebook|fb|instagram|insta)\b.*\b(ads?|boost|campaign)\b|\b(ads?\s*(spend|payment|top\s*up)|ad\s*account)\b/i },
  { code: 'opex.equipment', words: /\b(ipad|laptop|macbook|mac\s*mini|iphone|mouse|keyboard|monitor|ssd|hard\s*disk|usb|hub|charger|cable|pencil|tripod|mic|camera)\b/i },
  { code: 'opex.utilities', words: /\b(recharge|airtel|jio|bsnl|vodafone|vi\s*prepaid|wifi|wi-fi|broadband|internet|electricity|kseb)\b/i },
  { code: 'opex.travel', words: /\b(fuel|petrol|diesel|travel|bus|train|taxi|uber|ola|auto\s*fare|commute|parking|toll)\b/i },
  { code: 'opex.office_supplies', words: /\b(print|printing|stationery|xerox|photocopy|paper|lamination)\b/i },
  { code: 'opex.entertainment', words: /\b(food|tea|coffee|lunch|dinner|breakfast|snacks?|meal|treat)\b/i },
]

export function guessExpenseCode(remarks: string | null | undefined): string | null {
  const text = remarks ?? ''
  for (const rule of CATEGORY_RULES) if (rule.words.test(text)) return rule.code
  return null
}

/** A bank named in the text, as a name fragment to match bank_accounts by. */
export function bankHint(remarks: string | null | undefined): string | null {
  const text = remarks ?? ''
  if (/\b(hdfc|giga)\b/i.test(text)) return 'hdfc'
  if (/\bkotak\b/i.test(text)) return 'kotak'
  if (/\bjupiter\b/i.test(text)) return 'jupiter'
  return null
}

export function planFinanceItem(item: FinanceItem): FinancePlan {
  const words = cleanRemarks(item.remarks)
  const method = (item.method ?? '').trim()

  if (item.kind === 'paid_for_cirqle') {
    const description = words || item.category?.trim() || 'Cirqle cost paid by Farooq'
    return {
      entry: {
        type: 'outflow',
        accountCode: guessExpenseCode(item.remarks),
        description,
        paidVia: `Farooq (personal)${method ? ` · ${method}` : ''}`,
        usesBank: false,
        bankHint: null,
        ownerOnEntry: false,
      },
      credit: {
        direction: 'returned',
        notes: `Paid a Cirqle cost from his own money: ${description} (finance app)`,
      },
    }
  }

  if (item.kind === 'cirqle_paid_for_me') {
    const what = words || item.category?.trim() || 'personal payment'
    return {
      entry: {
        type: 'outflow',
        accountCode: CREDIT_GIVEN_CODE,
        description: `Paid for Farooq — ${what}`,
        paidVia: null,
        usesBank: true,
        bankHint: bankHint(item.remarks),
        ownerOnEntry: true,
      },
      credit: { direction: 'given', notes: `Cirqle paid for Farooq: ${what} (finance app)` },
    }
  }

  const from = method ? ` from ${method}` : ''
  return {
    entry: {
      type: 'inflow',
      accountCode: CREDIT_RETURN_CODE,
      description: `Money from Farooq${from}${words ? ` — ${words}` : ''}`,
      paidVia: null,
      usesBank: true,
      bankHint: bankHint(item.remarks),
      ownerOnEntry: true,
    },
    credit: { direction: 'returned', notes: `Farooq put money into Cirqle${from}${words ? `: ${words}` : ''} (finance app)` },
  }
}

/* ── Finding money the cash book already has ────────────────────────────── */

export interface CashbookCandidate {
  id: string
  type: string
  amount_inr: number | string | null
  entry_date: string
  /** The entry's category account code, when it has one. */
  account_code?: string | null
  /** Already claimed by another finance entry OF THE SAME KIND. */
  claimed?: boolean
}

/** Days from a to b (b − a), for YYYY-MM-DD dates. */
export function daysBetween(a: string, b: string): number {
  const t = (d: string) => { const [y, m, day] = d.split('-').map(Number); return Date.UTC(y, m - 1, day) }
  return Math.round((t(b) - t(a)) / 86_400_000)
}
export const dayGap = (a: string, b: string) => Math.abs(daysBetween(a, b))

export const EMI_TOLERANCE = 0.05

/**
 * How far from the finance date a cash book entry may be and still be this
 * money, in days: [before, after].
 *
 * A cost Farooq fronted is usually booked in the cash book LATER — on the day
 * Cirqle pays him back or pays his card ("Paid to One Card for Claude", a
 * month after the charge). So it looks up to 60 days ahead. The other two are
 * bank movements, but the finance app's date is the day he TYPED it, which
 * can be a week off the bank's ("Cleared ipad mini emi from cirqle" on 13 Apr;
 * the Jupiter debit and the cash book entry are 21 Apr) — so a week each way.
 */
export function matchRange(kind: FinanceSyncKind): [number, number] {
  return kind === 'paid_for_cirqle' ? [3, 60] : [7, 7]
}

/**
 * The cash book entry that is already this money: same direction, same amount
 * to the paisa (an instalment: up to 5% more), inside the kind's date range,
 * and not claimed by another finance entry of the same kind. The nearest date
 * wins.
 *
 * One cash book entry may be claimed once per kind. A cost he fronted and
 * Cirqle paying his card for it are the SAME money from Cirqle's side — one
 * expense in the cash book — so both finance entries point at it and nothing
 * is written for either.
 *
 * A fronted cost matches only an ordinary expense (never a credit entry of
 * the same amount, which is a different thing); the bank kinds match any.
 */
export function findExisting(item: FinanceItem, plan: FinancePlan, candidates: readonly CashbookCandidate[]): CashbookCandidate | null {
  const amount = round2(item.amount)
  const costOnly = item.kind === 'paid_for_cirqle'
  const [before, after] = matchRange(item.kind)
  let best: CashbookCandidate | null = null
  let bestGap = Infinity
  for (const c of candidates) {
    if (c.claimed || c.type !== plan.entry.type) continue
    if (costOnly && (c.account_code ?? '').startsWith('financial.')) continue
    if (!amountMatches(amount, round2(Number(c.amount_inr)), !!item.emi)) continue
    const diff = daysBetween(item.date, c.entry_date)
    if (diff < -before || diff > after) continue
    const gap = Math.abs(diff)
    if (gap < bestGap) { best = c; bestGap = gap }
  }
  return best
}

export function amountMatches(wanted: number, found: number, emi: boolean): boolean {
  if (Math.abs(found - wanted) <= 0.005) return true
  return emi && found > wanted && found <= round2(wanted * (1 + EMI_TOLERANCE))
}

/** The date window to fetch candidates for. */
export function matchWindow(kind: FinanceSyncKind, date: string): { from: string; to: string } {
  const [y, m, d] = date.split('-').map(Number)
  const [before, after] = matchRange(kind)
  const shift = (n: number) => new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
  return { from: shift(-before), to: shift(after) }
}
