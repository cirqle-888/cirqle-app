import { beforeEach, describe, expect, it, vi } from 'vitest'

const tablesTouched: string[] = []
let answer: { data: unknown; error: unknown } = { data: [], error: null }

// Every table answers with `answer`; the test only watches WHICH tables are
// reached, which is what shows whether the lock stopped the write.
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      tablesTouched.push(table)
      const b: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(answer).then(ok, fail),
      }
      for (const m of ['select', 'in', 'insert', 'update', 'eq', 'single', 'maybeSingle']) b[m] = () => b
      return b
    },
    rpc: async () => ({ data: null, error: null }),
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

describe('recordPayment and the Cash Book month lock', () => {
  beforeEach(() => { tablesTouched.length = 0 })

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
