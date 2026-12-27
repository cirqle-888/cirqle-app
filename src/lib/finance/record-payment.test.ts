import { beforeEach, describe, expect, it, vi } from 'vitest'

type Answer = { data: unknown; error: unknown }

const tablesTouched: string[] = []
/** Every write, as "table.insert" / "table.update" / "table.delete", in order. */
const writes: string[] = []
/** What every call answers unless `answers` or `rpcAnswers` names it. */
let answer: Answer = { data: [], error: null }
/**
 * Per call: "payments.insert", "invoices.update", "payments.delete",
 * "period_locks.select" … A list answers one call after another, and its last
 * answer repeats.
 */
let answers: Record<string, Answer | Answer[]> = {}
let rpcAnswers: Record<string, Answer> = {}

function answerFor(key: string): Answer {
  const a = answers[key]
  if (!a) return answer
  if (!Array.isArray(a)) return a
  return a.length > 1 ? a.shift()! : a[0]
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      tablesTouched.push(table)
      let op = 'select'
      const b: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
          Promise.resolve(answerFor(`${table}.${op}`)).then(ok, fail),
      }
      for (const m of ['select', 'in', 'eq', 'is', 'limit', 'single', 'maybeSingle']) b[m] = () => b
      for (const m of ['insert', 'update', 'delete']) b[m] = () => { op = m; writes.push(`${table}.${m}`); return b }
      return b
    },
    rpc: async (name: string) => rpcAnswers[name] ?? { data: null, error: null },
  }),
}))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))

import { recordPayment, type RecordInvoicePaymentInput } from './record-payment'

const input: RecordInvoicePaymentInput = {
  invoiceId: 'inv1', invoiceNumber: 'INV-1', clientId: 'c1', clientCode: 'ABC', clientName: 'Client',
  amount: 25000, currency: 'INR', amountInr: 25000, exchangeRate: 1, rateSource: 'fixed',
  rateDate: '2026-11-28', paymentDate: '2026-11-28', paymentMethod: 'bank', reference: null, notes: null,
  bankAccountId: null, newPaid: 25000, newPaidInr: 25000, newStatus: 'paid', categoryId: null, employeeId: 'e1',
}

beforeEach(() => {
  tablesTouched.length = 0
  writes.length = 0
  answer = { data: [], error: null }
  answers = {}
  rpcAnswers = {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('recordPayment and the Cash Book month lock', () => {
  it('refuses a receipt dated in a locked month and writes nothing', async () => {
    answer = { data: [{ month: 11, year: 2026 }], error: null }
    const res = await recordPayment(input)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/November 2026 is locked/)
    expect(tablesTouched).toEqual(['period_locks'])
  })

  it('fails closed when the lock cannot be read', async () => {
    answer = { data: null, error: { message: 'timeout' } }
    const res = await recordPayment(input)
    expect(res.ok).toBe(false)
    expect(tablesTouched).not.toContain('payments')
  })

  it('goes on to the payment when the month is open', async () => {
    answer = { data: [], error: null }
    await recordPayment(input).catch(() => { /* the stand-in does not model the rest */ })
    expect(tablesTouched[0]).toBe('period_locks')
    expect(tablesTouched).toContain('payments')
  })
})

describe('recordPayment when a later step fails', () => {
  const LINKED: Answer = { data: [{ id: 'a1' }], error: null }
  const NOT_LINKED: Answer = { data: [], error: null }

  /**
   * The month is open and every step works, unless a test says otherwise. As on
   * the live database, the entry arrives already linked to its invoice (the
   * database does that for an entry inserted with an invoice_id).
   */
  function allGood() {
    answers = {
      'period_locks.select': { data: [], error: null },
      'payments.insert': { data: { id: 'p1' }, error: null },
      'payments.delete': { data: null, error: null },
      'invoices.update': { data: null, error: null },
      'cashbook_entries.insert': { data: { id: 'e1' }, error: null },
      'cashbook_invoice_allocations.select': LINKED,
      'cashbook_invoice_allocations.insert': { data: null, error: null },
    }
    rpcAnswers = { generate_receipt_number: { data: 'RCPT-1', error: null } }
  }

  it('records the payment and the Cash Book entry, and adds no second link when the database made one', async () => {
    allGood()
    const res = await recordPayment(input)
    expect(res).toEqual({ ok: true, data: { paymentId: 'p1', cashbookEntryId: 'e1', receiptNumber: 'RCPT-1' } })
    expect(writes).toEqual(['payments.insert', 'invoices.update', 'cashbook_entries.insert'])
  })

  it('adds the link itself on a database that does not', async () => {
    allGood()
    answers['cashbook_invoice_allocations.select'] = NOT_LINKED
    const res = await recordPayment(input)
    expect(res).toEqual({ ok: true, data: { paymentId: 'p1', cashbookEntryId: 'e1', receiptNumber: 'RCPT-1' } })
    expect(writes).toEqual(['payments.insert', 'invoices.update', 'cashbook_entries.insert', 'cashbook_invoice_allocations.insert'])
  })

  it('does not warn when its own link is refused because the database had already made one', async () => {
    allGood()
    // The first look fails, the insert is refused as over-allocation, the second look finds the link.
    answers['cashbook_invoice_allocations.select'] = [{ data: null, error: { message: 'timeout' } }, LINKED]
    answers['cashbook_invoice_allocations.insert'] = { data: null, error: { message: 'Over-allocation detected: Total allocated (50000) exceeds cashbook entry amount (25000)' } }
    const res = await recordPayment(input)
    expect(res.ok).toBe(true)
    expect(res.warning).toBeUndefined()
  })

  it('warns when the Cash Book entry is really not linked to the invoice', async () => {
    allGood()
    answers['cashbook_invoice_allocations.select'] = NOT_LINKED
    answers['cashbook_invoice_allocations.insert'] = { data: null, error: { message: 'no link' } }
    const res = await recordPayment(input)
    expect(res.ok).toBe(true)
    expect(res.warning).toMatch(/in the Cash Book, but it was not linked to INV-1 \(no link\)/)
    expect(res.data).toEqual({ paymentId: 'p1', cashbookEntryId: 'e1', receiptNumber: 'RCPT-1' })
  })

  it('takes the payment row back out when the invoice cannot be updated', async () => {
    allGood()
    answers['invoices.update'] = { data: null, error: { message: 'timeout' } }
    const res = await recordPayment(input)
    expect(res).toEqual({ ok: false, error: 'timeout' })
    expect(writes).toEqual(['payments.insert', 'invoices.update', 'payments.delete'])
  })

  it('takes the payment row back out when the paid-amount function fails', async () => {
    allGood()
    rpcAnswers.increment_invoice_paid = { data: null, error: { code: '42501', message: 'permission denied' } }
    const res = await recordPayment({ ...input, appliedInvoiceCcy: 25000, appliedInr: 25000 })
    expect(res).toEqual({ ok: false, error: 'permission denied' })
    expect(writes).toEqual(['payments.insert', 'payments.delete'])
  })

  it('still falls back to the plain update when that function is not installed', async () => {
    allGood()
    rpcAnswers.increment_invoice_paid = { data: null, error: { code: 'PGRST202', message: 'not found' } }
    const res = await recordPayment({ ...input, appliedInvoiceCcy: 25000, appliedInr: 25000 })
    expect(res.ok).toBe(true)
    expect(writes).not.toContain('payments.delete')
    expect(writes).toContain('invoices.update')
  })

  it('says so when the stranded payment row could not be removed', async () => {
    allGood()
    answers['invoices.update'] = { data: null, error: { message: 'timeout' } }
    answers['payments.delete'] = { data: null, error: { message: 'also down' } }
    const res = await recordPayment(input)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^timeout\. A payment row was saved and could not be removed/)
  })

  it('warns, and hands out no receipt number, when the Cash Book entry was not created', async () => {
    allGood()
    answers['cashbook_entries.insert'] = { data: null, error: { message: 'boom' } }
    const res = await recordPayment(input)
    expect(res.ok).toBe(true)
    expect(res.warning).toMatch(/saved on INV-1, but it was not added to the Cash Book \(boom\)/)
    expect(res.data).toEqual({ paymentId: 'p1', cashbookEntryId: null, receiptNumber: null })
    expect(writes).not.toContain('cashbook_invoice_allocations.insert')
    // The payment itself is real, so it stays.
    expect(writes).not.toContain('payments.delete')
  })
})
