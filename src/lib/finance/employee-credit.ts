/**
 * Employee credit, both ways, for one person or everybody.
 *
 * TOOK    money the company gave the person (credit_ledger 'given'), less
 *         what settled it (returned, or turned into drawings or salary).
 * GAVE    money the person paid or lent for the company
 *         (employee_paid_for_company 'paid_for_company'), less what the
 *         company paid back ('paid_back').
 * BALANCE took − gave. Above zero the person owes the company; below zero
 *         the company owes the person.
 *
 * Pure, over rows already read, so the sums are tested without a database.
 * Keyed by employee id; names are the caller's business (nameFor).
 */

const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

export type TookKind = 'given' | 'returned' | 'converted_drawings' | 'converted_salary'
export type GaveKind = 'paid_for_company' | 'paid_back'
export type CreditKind = TookKind | GaveKind

export const TOOK_KINDS: readonly TookKind[] = ['given', 'returned', 'converted_drawings', 'converted_salary']
export const GAVE_KINDS: readonly GaveKind[] = ['paid_for_company', 'paid_back']

/** How each line reads, in the words on screen. */
export const CREDIT_KIND_LABEL: Record<CreditKind, string> = {
  given: 'Took from company',
  returned: 'Returned to company',
  converted_drawings: 'Moved to owner drawings',
  converted_salary: 'Adjusted in salary',
  paid_for_company: 'Gave to company',
  paid_back: 'Company paid back',
}

export interface CreditLine {
  id: string
  employeeId: string
  kind: CreditKind
  amountInr: number
  date: string
  notes: string | null
}

export interface EmployeeCreditSummary {
  employeeId: string
  /** Credit taken from the company, before anything settled it. */
  tookInr: number
  /** Returned, or turned into drawings or salary. */
  tookSettledInr: number
  /** Still with the person: took − settled. */
  tookOpenInr: number
  /** Paid or lent for the company. */
  gaveInr: number
  gavePaidBackInr: number
  /** Still owed to the person: gave − paid back. */
  gaveOpenInr: number
  /** tookOpen − gaveOpen. > 0 the person owes; < 0 the company owes. */
  balanceInr: number
  lines: CreditLine[]
}

export function isCreditKind(v: unknown): v is CreditKind {
  return typeof v === 'string' && (TOOK_KINDS as readonly string[]).concat(GAVE_KINDS).includes(v)
}

/** +1 when the line adds to what the person owes, −1 when it lowers it. */
export function signOf(kind: CreditKind): 1 | -1 {
  return kind === 'given' || kind === 'paid_back' ? 1 : -1
}

export function summarizeEmployeeCredit(lines: readonly CreditLine[]): EmployeeCreditSummary[] {
  const by = new Map<string, EmployeeCreditSummary>()
  for (const l of lines) {
    if (!isCreditKind(l.kind)) continue
    let s = by.get(l.employeeId)
    if (!s) {
      s = {
        employeeId: l.employeeId, tookInr: 0, tookSettledInr: 0, tookOpenInr: 0,
        gaveInr: 0, gavePaidBackInr: 0, gaveOpenInr: 0, balanceInr: 0, lines: [],
      }
      by.set(l.employeeId, s)
    }
    const amount = Math.abs(Number(l.amountInr) || 0)
    if (l.kind === 'given') s.tookInr += amount
    else if (l.kind === 'paid_for_company') s.gaveInr += amount
    else if (l.kind === 'paid_back') s.gavePaidBackInr += amount
    else s.tookSettledInr += amount
    s.lines.push(l)
  }
  const out = [...by.values()].map(s => {
    const tookOpen = s.tookInr - s.tookSettledInr
    const gaveOpen = s.gaveInr - s.gavePaidBackInr
    return {
      ...s,
      tookInr: round2(s.tookInr),
      tookSettledInr: round2(s.tookSettledInr),
      tookOpenInr: round2(tookOpen),
      gaveInr: round2(s.gaveInr),
      gavePaidBackInr: round2(s.gavePaidBackInr),
      gaveOpenInr: round2(gaveOpen),
      balanceInr: round2(tookOpen - gaveOpen),
      // Newest first, the way a statement is read on screen.
      lines: [...s.lines].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)),
    }
  })
  // Biggest balance either way first.
  out.sort((a, b) => Math.abs(b.balanceInr) - Math.abs(a.balanceInr) || a.employeeId.localeCompare(b.employeeId))
  return out
}

/** One sentence for a balance. */
export function balanceWords(balanceInr: number): { text: string; tone: 'owes' | 'owed' | 'clear' } {
  const amt = `₹${Math.abs(balanceInr).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
  if (balanceInr > 0) return { text: `Owes the company ${amt}`, tone: 'owes' }
  if (balanceInr < 0) return { text: `Company owes ${amt}`, tone: 'owed' }
  return { text: 'Nothing owed either way', tone: 'clear' }
}

/**
 * Why a new line should not be saved, or null. A pay-back or a return larger
 * than what is open would leave a balance nobody can explain.
 */
export function creditEntryRefusal(
  kind: CreditKind, amount: number, open: { tookOpenInr: number; gaveOpenInr: number },
): string | null {
  if (!isCreditKind(kind)) return 'Choose what kind of credit this is.'
  if (!Number.isFinite(amount) || amount <= 0) return 'Enter an amount above 0.'
  if (kind === 'paid_back' && amount > round2(open.gaveOpenInr) + 0.001) {
    return open.gaveOpenInr > 0
      ? `The company owes only ₹${open.gaveOpenInr.toLocaleString('en-IN')} to this person. Enter that much or less.`
      : 'The company owes this person nothing, so there is nothing to pay back.'
  }
  if (kind === 'returned' && amount > round2(open.tookOpenInr) + 0.001) {
    return open.tookOpenInr > 0
      ? `This person has only ₹${open.tookOpenInr.toLocaleString('en-IN')} to return. Enter that much or less.`
      : 'This person has no credit to return.'
  }
  return null
}
