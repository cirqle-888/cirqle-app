import { describe, it, expect } from 'vitest'
import { buildCreditLedger, stillOwing, UNATTRIBUTED, type CreditMovement, SETTLEMENTS, HITS_PNL } from './credit-ledger'

const move = (over: Partial<CreditMovement> = {}): CreditMovement => ({
  direction: 'given',
  employeeCqid: 'CQID001',
  amountInr: 50000,
  entryId: 'e1',
  entryDate: '2026-09-04',
  description: 'Withdraw for fund rolling',
  ...over,
})

describe('what is still owed', () => {
  it('subtracts what came back from what went out', () => {
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ amountInr: 50000, entryId: 'e2', entryDate: '2026-09-05' }),
      move({ direction: 'returned', amountInr: 20000, entryId: 'e3', entryDate: '2026-09-20' }),
    ])
    expect(led.totalGivenInr).toBe(100000)
    expect(led.totalReturnedInr).toBe(20000)
    expect(led.totalOutstandingInr).toBe(80000)
    expect(led.balances[0].employeeCqid).toBe('CQID001')
  })

  it('reads the DIRECTION, never the sign of the number', () => {
    // The ledger stores an outflow of 50,000 as 50,000 with type 'outflow'.
    // A ledger that trusted the sign would report this as a debt of zero.
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ direction: 'returned', amountInr: 50000, entryId: 'e2' }),
    ])
    expect(led.totalOutstandingInr).toBe(0)
  })

  it('survives an amount that arrives negative anyway', () => {
    const led = buildCreditLedger([move({ amountInr: -50000 })])
    expect(led.totalOutstandingInr).toBe(50000)
  })

  it('shows somebody who has paid back more than they took', () => {
    const led = buildCreditLedger([
      move({ amountInr: 10000 }),
      move({ direction: 'returned', amountInr: 15000, entryId: 'e2' }),
    ])
    expect(led.balances[0].outstandingInr).toBe(-5000)
  })

  it('keeps people apart', () => {
    const led = buildCreditLedger([
      move({ employeeCqid: 'CQID001', amountInr: 50000 }),
      move({ employeeCqid: 'CQID002', amountInr: 3000, entryId: 'e2' }),
    ])
    expect(led.balances.map(b => b.employeeCqid)).toEqual(['CQID001', 'CQID002'])
    expect(led.balances[0].outstandingInr).toBe(50000)
    expect(led.balances[1].outstandingInr).toBe(3000)
  })

  it('puts the largest debt first', () => {
    const led = buildCreditLedger([
      move({ employeeCqid: 'CQID002', amountInr: 1000 }),
      move({ employeeCqid: 'CQID003', amountInr: 90000, entryId: 'e2' }),
    ])
    expect(led.balances[0].employeeCqid).toBe('CQID003')
  })
})

describe('money out with nobody against it', () => {
  it('is reported, not dropped', () => {
    // A silent drop is how ₹50,000 goes missing from a balance that
    // otherwise looks tidy. It gets its own line and its own number.
    const led = buildCreditLedger([
      move({ employeeCqid: 'CQID001', amountInr: 50000 }),
      move({ employeeCqid: null, amountInr: 50000, entryId: 'e2' }),
    ])
    expect(led.totalOutstandingInr).toBe(100000)
    expect(led.unattributedInr).toBe(50000)
    expect(led.balances.some(b => b.employeeCqid === null)).toBe(true)
  })

  it('is zero when everything is attributed', () => {
    expect(buildCreditLedger([move()]).unattributedInr).toBe(0)
  })

  it('groups every unattributed entry into one bucket', () => {
    const led = buildCreditLedger([
      move({ employeeCqid: null, amountInr: 100 }),
      move({ employeeCqid: null, amountInr: 200, entryId: 'e2' }),
    ])
    expect(led.balances.filter(b => b.employeeCqid === null)).toHaveLength(1)
    expect(led.unattributedInr).toBe(300)
    expect(UNATTRIBUTED).toBe('unattributed')
  })
})

describe('the open debts on their own', () => {
  it('leaves out the settled and the overpaid', () => {
    const led = buildCreditLedger([
      move({ employeeCqid: 'CQID001', amountInr: 50000 }),
      move({ employeeCqid: 'CQID002', amountInr: 1000, entryId: 'e2' }),
      move({ employeeCqid: 'CQID002', direction: 'returned', amountInr: 1000, entryId: 'e3' }),
    ])
    expect(stillOwing(led).map(b => b.employeeCqid)).toEqual(['CQID001'])
  })

  it('is empty when nothing is owed', () => {
    expect(stillOwing(buildCreditLedger([]))).toEqual([])
  })
})

describe('what a balance carries with it', () => {
  it('keeps every movement, oldest first, for showing the working', () => {
    const led = buildCreditLedger([
      move({ entryDate: '2026-09-20', entryId: 'late' }),
      move({ entryDate: '2026-09-04', entryId: 'early' }),
    ])
    expect(led.balances[0].movements.map(m => m.entryId)).toEqual(['early', 'late'])
  })

  it('names nobody — CQIDs only', () => {
    // A balance sheet of who owes what is precisely the report where the
    // name-privacy rule matters most.
    const led = buildCreditLedger([move()])
    expect(JSON.stringify(led)).not.toMatch(/name/i)
  })
})

import { plannedCreditRows, CREDIT_GIVEN_CODE, CREDIT_RETURN_CODE } from './credit-ledger'

const facts = (over: Partial<Parameters<typeof plannedCreditRows>[0]> = {}) => ({
  accountCode: CREDIT_GIVEN_CODE,
  amountInr: 50000,
  entryDate: '2026-09-05',
  bankAccountId: 'bank-1',
  description: 'Withdraw for fund rolling',
  ...over,
})

describe('what a credit entry writes to the ledger', () => {
  it('writes NOTHING for an entry that is not a credit', () => {
    expect(plannedCreditRows(facts({ accountCode: 'opex.rent' }))).toEqual([])
    expect(plannedCreditRows(facts({ accountCode: null }))).toEqual([])
  })

  it('takes the entity smart mode named, when it named one', () => {
    const rows = plannedCreditRows(facts({
      smart: { mode: 'credit_given', entityType: 'employee', entityId: 'emp-9' },
    }))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ entity_id: 'emp-9', credit_type: 'given', amount: 50000 })
  })

  it('falls back to the split when smart mode was never touched', () => {
    // The case that lost two ₹50,000 withdrawals: saved without smart mode,
    // so the old gate wrote nothing at all.
    const rows = plannedCreditRows(facts({
      splits: [{ employeeId: 'emp-1', amountInr: 50000 }],
    }))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ entity_id: 'emp-1', amount: 50000 })
  })

  it('writes one row per person on a shared credit, at their own amounts', () => {
    const rows = plannedCreditRows(facts({
      amountInr: 30000,
      splits: [
        { employeeId: 'emp-1', amountInr: 20000 },
        { employeeId: 'emp-2', amountInr: 10000 },
      ],
    }))
    expect(rows.map(r => [r.entity_id, r.amount])).toEqual([['emp-1', 20000], ['emp-2', 10000]])
  })

  it('STILL writes a row when nobody is recorded at all', () => {
    // Not tidy, and that is the point: it puts the money on the Credits tab
    // with a blank where the name should be, where somebody can see it. The
    // alternative is the silence that hid ₹1,00,000.
    const rows = plannedCreditRows(facts())
    expect(rows).toHaveLength(1)
    expect(rows[0].entity_id).toBe(null)
    expect(rows[0].amount).toBe(50000)
    expect(rows[0].notes).toContain('no one recorded')
  })

  it('marks a return as returned, not given', () => {
    const rows = plannedCreditRows(facts({ accountCode: CREDIT_RETURN_CODE }))
    expect(rows[0].credit_type).toBe('returned')
  })

  it('stores a magnitude, whatever sign it is handed', () => {
    expect(plannedCreditRows(facts({ amountInr: -50000 }))[0].amount).toBe(50000)
  })

  it('keeps the entry description, and says who when smart mode named an "other"', () => {
    const rows = plannedCreditRows(facts({
      smart: { mode: 'credit_given', entityType: 'other', entityOther: 'Kalathingal' },
    }))
    expect(rows[0].notes).toBe('Withdraw for fund rolling (Kalathingal)')
    expect(rows[0].entity_type).toBe('other')
  })

  it('carries the date and bank through, which is what makes it reconcilable', () => {
    const rows = plannedCreditRows(facts())
    expect(rows[0]).toMatchObject({ credit_date: '2026-09-05', bank_account_id: 'bank-1' })
  })
})

describe('the three ways a credit ends', () => {
  it('cash back reduces what is owed', () => {
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ direction: 'returned', amountInr: 20000, entryId: 'r' }),
    ])
    expect(led.totalOutstandingInr).toBe(30000)
  })

  it('a conversion to the owner’s share reduces it too, and is not an expense', () => {
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ direction: 'converted_drawings', amountInr: 50000, entryId: 'd' }),
    ])
    expect(led.totalOutstandingInr).toBe(0)
    expect(led.totalConvertedToDrawingsInr).toBe(50000)
    expect(HITS_PNL).not.toContain('converted_drawings')
  })

  it('a conversion to salary reduces it, and IS an expense', () => {
    // The distinction that matters: the business has now spent the money,
    // where before it held a receivable. Without this somebody is paid and
    // it never appears as a cost.
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ direction: 'converted_salary', amountInr: 50000, entryId: 's' }),
    ])
    expect(led.totalOutstandingInr).toBe(0)
    expect(led.totalConvertedToSalaryInr).toBe(50000)
    expect(HITS_PNL).toContain('converted_salary')
  })

  it('handles one credit ending three different ways at once', () => {
    // ₹50,000 out: ₹20,000 back in cash, ₹20,000 becomes pay, ₹10,000 left.
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ direction: 'returned', amountInr: 20000, entryId: 'r' }),
      move({ direction: 'converted_salary', amountInr: 20000, entryId: 's' }),
    ])
    const b = led.balances[0]
    expect(b.givenInr).toBe(50000)
    expect(b.returnedInr).toBe(20000)
    expect(b.convertedToSalaryInr).toBe(20000)
    expect(b.outstandingInr).toBe(10000)
  })

  it('counts every settlement as settling, none as a second loan', () => {
    expect(SETTLEMENTS).toEqual(['returned', 'converted_drawings', 'converted_salary'])
    const led = buildCreditLedger([
      move({ amountInr: 90000 }),
      move({ direction: 'returned', amountInr: 30000, entryId: 'a' }),
      move({ direction: 'converted_drawings', amountInr: 30000, entryId: 'b' }),
      move({ direction: 'converted_salary', amountInr: 30000, entryId: 'c' }),
    ])
    expect(led.totalOutstandingInr).toBe(0)
    expect(led.totalGivenInr).toBe(90000)
  })

  it('leaves only the outstanding part as money that might come back', () => {
    // What expected cash may count. Converted money is spent, not owed.
    const led = buildCreditLedger([
      move({ amountInr: 50000 }),
      move({ direction: 'converted_drawings', amountInr: 50000, entryId: 'd' }),
      move({ employeeCqid: 'CQID002', amountInr: 8000, entryId: 'x' }),
    ])
    expect(led.totalOutstandingInr).toBe(8000)
  })
})

import { creditSalaryJournalLines, SALARY_FROM_CREDIT_CODE, PAYROLL_ACCOUNTS } from './credit-ledger'
import { buildCompanyPnl } from './pnl'

describe('credit that became pay reaches the P&L', () => {
  it('turns only converted_salary into a journal line', () => {
    const lines = creditSalaryJournalLines([
      move({ amountInr: 100000 }),
      move({ direction: 'returned', amountInr: 10000, entryId: 'r' }),
      move({ direction: 'converted_drawings', amountInr: 30000, entryId: 'd' }),
      move({ direction: 'converted_salary', amountInr: 20000, entryId: 's' }),
    ])
    expect(lines).toHaveLength(1)
    expect(lines[0].id).toBe('credit:s')
  })

  it('books it as an expense — negative, opex, company scope', () => {
    const [line] = creditSalaryJournalLines([
      move({ direction: 'converted_salary', amountInr: 20000, entryId: 's' }),
    ])
    expect(line.amountInr).toBe(-20000)
    expect(line.section).toBe('opex')
    expect(line.scope).toBe('company')
    expect(line.accountCode).toBe(SALARY_FROM_CREDIT_CODE)
    expect(line.isTransfer).toBe(false)
  })

  it('keeps its own account rather than hiding inside paid salaries', () => {
    // A row on opex.salaries that no cashbook entry backs cannot be
    // drilled into. Separate account, and the payroll total spans both.
    expect(SALARY_FROM_CREDIT_CODE).not.toBe('opex.salaries')
    expect(PAYROLL_ACCOUNTS).toContain('opex.salaries')
    expect(PAYROLL_ACCOUNTS).toContain(SALARY_FROM_CREDIT_CODE)
  })

  it('shows up as spend on the statement', () => {
    const pnl = buildCompanyPnl(creditSalaryJournalLines([
      move({ direction: 'converted_salary', amountInr: 20000, entryId: 's', entryDate: '2026-09-20' }),
    ]))
    const opex = pnl.sections.find(s => s.section === 'opex')
    expect(opex?.totalInr).toBe(-20000)
  })

  it('carries no employee id — the ledger reports CQIDs, never names', () => {
    const [line] = creditSalaryJournalLines([
      move({ direction: 'converted_salary', amountInr: 20000, entryId: 's' }),
    ])
    expect(line.employeeId).toBeNull()
    expect(JSON.stringify(line)).not.toMatch(/CQID/)
  })

  it('is empty when nothing was converted, so the P&L is untouched', () => {
    expect(creditSalaryJournalLines([move(), move({ direction: 'returned', entryId: 'r' })])).toEqual([])
  })
})

import { settlementRefusal } from './credit-ledger'

describe('what a settlement is not allowed to do', () => {
  it('refuses more than is outstanding', () => {
    expect(settlementRefusal(50000, 90000)).toBe('That is more than the ₹50,000 outstanding.')
  })

  it('allows exactly the outstanding amount', () => {
    expect(settlementRefusal(50000, 50000)).toBeNull()
  })

  it('allows a partial', () => {
    expect(settlementRefusal(50000, 1)).toBeNull()
  })

  it('refuses when nothing is owed', () => {
    expect(settlementRefusal(0, 1000)).toBe('Nothing is outstanding to settle.')
  })

  it('refuses a balance already over-settled', () => {
    expect(settlementRefusal(-5000, 1000)).toBe('Nothing is outstanding to settle.')
  })

  it('refuses zero, blank and rubbish amounts', () => {
    for (const bad of [0, NaN, -0]) expect(settlementRefusal(50000, bad)).toBe('Enter an amount to settle.')
  })

  it('reads a negative amount as its magnitude, not as a credit', () => {
    // -90,000 against 50,000 outstanding is still over-settling.
    expect(settlementRefusal(50000, -90000)).toMatch(/more than/)
  })

  it('checks the amount before the balance, so a blank field says so', () => {
    expect(settlementRefusal(0, 0)).toBe('Enter an amount to settle.')
  })
})

import {
  overSettled, creditLineRefusal, creditReturnRefusal, readCreditMovements, fetchCreditMovements,
} from './credit-ledger'

describe('somebody with more returned than given', () => {
  // The Credits tab as it stood: two lines owing 40,000 + 5,000, and a third
  // person over-returned by 15,000. It listed the first two under "Still owed
  // ₹30,000" and never showed the third.
  const led = buildCreditLedger([
    move({ employeeCqid: 'CQID901', amountInr: 50000, entryId: 'g1' }),
    move({ employeeCqid: 'CQID901', direction: 'returned', amountInr: 10000, entryId: 'r1' }),
    move({ employeeCqid: null, amountInr: 5000, entryId: 'g2' }),
    move({ employeeCqid: 'CQID902', amountInr: 20000, entryId: 'g3' }),
    move({ employeeCqid: 'CQID902', direction: 'returned', amountInr: 35000, entryId: 'r2' }),
  ])

  it('is listed on its own, apart from the people who owe', () => {
    expect(stillOwing(led).map(b => [b.employeeCqid, b.outstandingInr])).toEqual([['CQID901', 40000], [null, 5000]])
    expect(overSettled(led).map(b => [b.employeeCqid, b.outstandingInr])).toEqual([['CQID902', -15000]])
  })

  it('the two lists together add up to the total the tab shows', () => {
    const listed = [...stillOwing(led), ...overSettled(led)].reduce((n, b) => n + b.outstandingInr, 0)
    expect(listed).toBe(led.totalOutstandingInr)
    expect(led.totalOutstandingInr).toBe(30000)
    // What the tab used to list under that total:
    expect(stillOwing(led).reduce((n, b) => n + b.outstandingInr, 0)).toBe(45000)
  })

  it('a settled balance of exactly zero is in neither list', () => {
    const even = buildCreditLedger([move({ amountInr: 100 }), move({ direction: 'returned', amountInr: 100, entryId: 'e2' })])
    expect(stillOwing(even)).toEqual([])
    expect(overSettled(even)).toEqual([])
  })
})

describe('what the Add Credit form may save', () => {
  it('refuses zero, negative, blank and rubbish amounts', () => {
    for (const bad of [0, -1, -5000, NaN, Infinity, -Infinity]) {
      expect(creditLineRefusal('given', bad)).toBe('Enter an amount above zero.')
      expect(creditLineRefusal('returned', bad)).toBe('Enter an amount above zero.')
    }
  })

  it('allows the two kinds the form offers, at any amount above zero', () => {
    expect(creditLineRefusal('given', 0.01)).toBeNull()
    expect(creditLineRefusal('returned', 75000)).toBeNull()
  })

  it('refuses a conversion or an unknown kind: those go through Settle, which checks the balance', () => {
    for (const kind of ['converted_salary', 'converted_drawings', '', 'GIVEN', 'refund']) {
      expect(creditLineRefusal(kind, 1000)).toBe('Choose Credit Given or Credit Returned.')
    }
  })
})

describe('a return typed into the Add Credit form', () => {
  it('refuses more than the person owes, and says what to do instead', () => {
    const why = creditReturnRefusal(15000, 30000, 'CQID902')
    expect(why).toBe('CQID902 owes ₹15,000. A return of ₹30,000 is more than that. If more was given, add the Credit Given first.')
  })

  it('refuses a return from somebody who owes nothing, or is already over-returned', () => {
    for (const outstanding of [0, -5000]) {
      expect(creditReturnRefusal(outstanding, 1000, 'CQID902')).toMatch(/^CQID902 has no credit outstanding/)
    }
  })

  it('allows a part and allows exactly what is owed', () => {
    expect(creditReturnRefusal(15000, 1, 'CQID902')).toBeNull()
    expect(creditReturnRefusal(15000, 15000, 'CQID902')).toBeNull()
    expect(creditReturnRefusal(15000.5, 15000.5, 'CQID902')).toBeNull()
  })

  it('reads a negative amount as its magnitude', () => {
    expect(creditReturnRefusal(15000, -30000, 'CQID902')).toMatch(/more than that/)
  })

  it('carries a CQID and never a name', () => {
    expect(creditReturnRefusal(15000, 30000, 'CQID902')).not.toMatch(/Made-up|Person/)
  })
})

describe('reading the ledger before a write', () => {
  const table = (pages: unknown[][], failOn = -1) => {
    let call = 0
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'gte', 'lte', 'order']) q[m] = () => q
    q.range = async () => {
      const i = call++
      return i === failOn ? { data: null, error: { message: 'timed out' } } : { data: pages[i] ?? [], error: null }
    }
    return { from: () => q }
  }
  const row = (id: string, credit_type = 'given', amount = 1000) =>
    ({ id, credit_type, amount, credit_date: '2026-12-01', notes: null, entity_id: 'emp-1', employee: { cqid: 'CQID901' } })

  it('says when the table could not be read, where the page read answers with nothing', async () => {
    const failing = table([[]], 0)
    expect(await readCreditMovements(failing)).toEqual({ movements: [], error: 'timed out' })
    // The forgiving read a page uses is unchanged: an empty list, no error to see.
    expect(await fetchCreditMovements(table([[]], 0))).toEqual([])
  })

  it('a failure on a later page is a failure, not a short list', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => row(`r${i}`))
    const res = await readCreditMovements(table([full, [row('last')]], 1))
    expect(res.error).toBe('timed out')
    expect(res.movements).toEqual([])
  })

  it('reads every page when there is no failure', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => row(`r${i}`))
    const res = await readCreditMovements(table([full, [row('last', 'returned', 250)]]))
    expect(res.error).toBeNull()
    expect(res.movements).toHaveLength(1001)
    expect(res.movements.at(-1)).toMatchObject({ direction: 'returned', employeeCqid: 'CQID901', amountInr: 250 })
  })
})

describe('the same return recorded in two places', () => {
  // Why neither form on the Credits tab tells anybody to "record it in the
  // cashbook too" any more: the Cash Book entry writes its own line.
  it('a Credit Returned entry in the Cash Book lowers the balance by itself', () => {
    const [fromCashBook] = plannedCreditRows(facts({
      accountCode: CREDIT_RETURN_CODE, amountInr: 5000,
      smart: { mode: 'credit_return', entityType: 'employee', entityId: 'emp-2' },
    }))
    expect(fromCashBook).toMatchObject({ credit_type: 'returned', entity_id: 'emp-2', amount: 5000 })

    const led = buildCreditLedger([
      move({ employeeCqid: 'CQID902', amountInr: 20000, entryId: 'g' }),
      move({ employeeCqid: 'CQID902', direction: fromCashBook.credit_type, amountInr: fromCashBook.amount, entryId: 'cashbook' }),
    ])
    expect(led.balances[0].outstandingInr).toBe(15000)
  })

  it('saved on the Credits tab as well, the one return comes off twice', () => {
    const led = buildCreditLedger([
      move({ employeeCqid: 'CQID902', amountInr: 20000, entryId: 'g' }),
      move({ employeeCqid: 'CQID902', direction: 'returned', amountInr: 5000, entryId: 'cashbook' }),
      move({ employeeCqid: 'CQID902', direction: 'returned', amountInr: 5000, entryId: 'settle' }),
    ])
    // ₹5,000 came back. The balance says ₹10,000 is owed, not ₹15,000.
    expect(led.balances[0].outstandingInr).toBe(10000)
  })
})
