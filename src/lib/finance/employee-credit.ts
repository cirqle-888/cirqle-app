/**
 * Employee credit, both ways, for one person or everybody.
 *
 * TOOK     money the company gave the person (credit_ledger 'given'), less
 *          what settled it (returned, or turned into drawings or salary).
 * ADVANCE  salary advances still pending (salary_advances). Also money the
 *          person has from the company; the next payslip takes it back, so a
 *          recovered advance simply stops being counted.
 * GAVE     money the person paid or lent for the company
 *          (employee_paid_for_company 'paid_for_company'), less what the
 *          company paid back ('paid_back').
 * BALANCE  took + advance − gave. Above zero the person owes the company;
 *          below zero the company owes the person.
 *
 * Pure, over rows already read, so the sums are tested without a database.
 * Keyed by employee id; names are the caller's business (nameFor).
 */

const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

export type TookKind = 'given' | 'returned' | 'converted_drawings' | 'converted_salary'
export type GaveKind = 'paid_for_company' | 'paid_back'
export type CreditKind = TookKind | GaveKind | 'salary_advance'

export const TOOK_KINDS: readonly TookKind[] = ['given', 'returned', 'converted_drawings', 'converted_salary']
export const GAVE_KINDS: readonly GaveKind[] = ['paid_for_company', 'paid_back']

/** How each line reads, in the words on screen. */
export const CREDIT_KIND_LABEL: Record<CreditKind, string> = {
  given: 'Took from company',
  returned: 'Returned to company',
  converted_drawings: 'Moved to owner drawings',
  converted_salary: 'Adjusted in salary',
  salary_advance: 'Salary advance, not yet deducted',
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
  /** Still with the person: took − settled. Below zero = more came back than was taken. */
  tookOpenInr: number
  /** Salary advances the payslips have not taken back yet. */
  advanceOpenInr: number
  /** Paid or lent for the company. */
  gaveInr: number
  gavePaidBackInr: number
  /** Still owed to the person: gave − paid back. */
  gaveOpenInr: number
  /** tookOpen + advanceOpen − gaveOpen. > 0 the person owes; < 0 the company owes. */
  balanceInr: number
  lines: CreditLine[]
}

export const isTookKind = (v: unknown): v is TookKind => (TOOK_KINDS as readonly unknown[]).includes(v)
export const isGaveKind = (v: unknown): v is GaveKind => (GAVE_KINDS as readonly unknown[]).includes(v)
export const isCreditKind = (v: unknown): v is CreditKind => isTookKind(v) || isGaveKind(v) || v === 'salary_advance'

/** +1 when the line adds to what the person owes, −1 when it lowers it. */
export function signOf(kind: CreditKind): 1 | -1 {
  return kind === 'given' || kind === 'salary_advance' || kind === 'paid_back' ? 1 : -1
}

/** "₹1,200", and "−₹1,200" below zero: a minus is never dropped. */
export function inrText(v: number): string {
  return `${v < 0 ? '−' : ''}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
}

export function summarizeEmployeeCredit(lines: readonly CreditLine[]): EmployeeCreditSummary[] {
  const by = new Map<string, EmployeeCreditSummary>()
  for (const l of lines) {
    // A kind this build does not know is left out, not counted as a repayment.
    if (!isCreditKind(l.kind)) continue
    let s = by.get(l.employeeId)
    if (!s) {
      s = {
        employeeId: l.employeeId, tookInr: 0, tookSettledInr: 0, tookOpenInr: 0, advanceOpenInr: 0,
        gaveInr: 0, gavePaidBackInr: 0, gaveOpenInr: 0, balanceInr: 0, lines: [],
      }
      by.set(l.employeeId, s)
    }
    const amount = Math.abs(Number(l.amountInr) || 0)
    if (l.kind === 'given') s.tookInr += amount
    else if (l.kind === 'salary_advance') s.advanceOpenInr += amount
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
      advanceOpenInr: round2(s.advanceOpenInr),
      gaveInr: round2(s.gaveInr),
      gavePaidBackInr: round2(s.gavePaidBackInr),
      gaveOpenInr: round2(gaveOpen),
      balanceInr: round2(tookOpen + s.advanceOpenInr - gaveOpen),
      // Newest first, the way a statement is read on screen.
      lines: [...s.lines].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)),
    }
  })
  // Biggest balance either way first.
  out.sort((a, b) => Math.abs(b.balanceInr) - Math.abs(a.balanceInr) || a.employeeId.localeCompare(b.employeeId))
  return out
}

/** Something is still open, even where the two sides cancel out to zero. */
export function hasOpenCredit(s: EmployeeCreditSummary): boolean {
  return s.tookOpenInr !== 0 || s.advanceOpenInr !== 0 || s.gaveOpenInr !== 0
}

/** One sentence for a balance. */
export function balanceWords(balanceInr: number): { text: string; tone: 'owes' | 'owed' | 'clear' } {
  const amt = inrText(Math.abs(balanceInr))
  if (balanceInr > 0) return { text: `Owes the company ${amt}`, tone: 'owes' }
  if (balanceInr < 0) return { text: `Company owes ${amt}`, tone: 'owed' }
  return { text: 'Nothing owed either way', tone: 'clear' }
}

/**
 * What to check when a side is below zero, or null. Nobody returns more than
 * they took: it is a return saved twice, or a credit that was never entered.
 * HR & Payroll → Credits says the same of the same rows (overSettled).
 */
export function overSettledNote(s: Pick<EmployeeCreditSummary, 'tookOpenInr' | 'gaveOpenInr'>): string | null {
  const notes: string[] = []
  if (s.tookOpenInr < 0) notes.push(`${inrText(-s.tookOpenInr)} more was returned than was taken.`)
  if (s.gaveOpenInr < 0) notes.push(`${inrText(-s.gaveOpenInr)} more was paid back than was given.`)
  return notes.length ? `${notes.join(' ')} Check the entries: one may be saved twice, or one is missing.` : null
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
  if (kind === 'paid_back' && amount > round2(open.gaveOpenInr)) {
    return open.gaveOpenInr > 0
      ? `The company owes only ${inrText(open.gaveOpenInr)} to this person. Enter that much or less.`
      : 'The company owes this person nothing, so there is nothing to pay back.'
  }
  if (kind === 'returned' && amount > round2(open.tookOpenInr)) {
    return open.tookOpenInr > 0
      ? `This person has only ${inrText(open.tookOpenInr)} to return. Enter that much or less.`
      : 'This person has no credit to return.'
  }
  return null
}
