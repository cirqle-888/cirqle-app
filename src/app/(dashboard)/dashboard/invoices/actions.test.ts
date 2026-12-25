import { beforeEach, describe, expect, it, vi } from 'vitest'

// A read that fails is not "no rows". These tests script what each table
// answers, call by call, and watch which writes happen.

type Answer = { data?: unknown; error?: unknown; count?: number | null }

const state = vi.hoisted(() => ({
  /** "table.op" -> one answer, or a list answered one call after another (the last repeats). */
  answers: {} as Record<string, unknown>,
  /** Every write as "table.op", in order, with what was written. */
  writes: [] as { call: string; payload: unknown }[],
}))

function answerFor(key: string): Answer {
  const a = state.answers[key] as Answer | Answer[] | undefined
  if (!a) return { data: [], error: null }
  if (!Array.isArray(a)) return a
  return a.length > 1 ? a.shift()! : a[0]
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/permissions/check', () => {
  const ok = async () => ({ ok: true, employeeId: 'e1', isAdmin: true })
  return { requirePermission: ok, requireAnyPermission: ok, requireReadPermission: ok, loadCurrentUser: async () => null }
})
vi.mock('@/lib/permissions/strip', () => ({
  financialVisibility: () => ({ billingAmounts: true, billingLinePricing: true }),
  stripInvoiceList: (rows: unknown) => rows,
}))
vi.mock('@/lib/finance/record-payment', () => ({ recordPayment: vi.fn() }))
vi.mock('@/lib/sync/integrity', () => ({ syncDraftInvoices: vi.fn(), syncDraftInvoiceExpenses: vi.fn() }))
vi.mock('@/lib/packages/sync-invoice', () => ({ syncInvoicePackageLines: vi.fn(async () => ({ feeLines: 0 })) }))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      let op = 'select'
      const q: Record<string, unknown> = {}
      const chain = new Proxy(q, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
              Promise.resolve(answerFor(`${table}.${op}`)).then(ok, fail)
          }
          if (prop === 'insert' || prop === 'update' || prop === 'delete') {
            return (payload?: unknown) => { op = prop; state.writes.push({ call: `${table}.${prop}`, payload }); return chain }
          }
          return () => chain
        },
      })
      return chain
    },
  }),
}))

import {
  addManualInvoiceLine, addTasksToInvoice, applyInvoiceRefresh, deleteInvoiceAction, findMissedTasks, previewInvoiceRefresh,
  saveInvoiceTotals, serverResyncInvoiceTasks, setClientServiceColumnDefault,
} from './actions'

const TIMEOUT = { data: null, error: { message: 'canceling statement due to statement timeout' } }
const DRAFT = { id: 'inv1', client_id: 'c1', status: 'draft', currency: 'INR', paid_amount: 0, tax_rate: 0, tax_amount: 0, discount_amount: 0, previous_balance: 0 }
const TASK = { id: 't1', title: 'Poster', client_id: 'c1', status: 'done', quantity: 1, currency: 'INR', billing_amount: 5000, billing_amount_inr: 5000, is_billable: true, deleted_at: null, package_id: null, task_date: '2026-12-10' }

const calls = () => state.writes.map(w => w.call)

beforeEach(() => {
  state.answers = {}
  state.writes.length = 0
})

describe('re-totalling an invoice', () => {
  it('writes the total from the lines and expenses it read', async () => {
    state.answers = {
      'invoice_items.select': { data: [{ total: 5000 }, { total: 2500 }], error: null },
      'invoice_expense_items.select': { data: [{ amount: 500 }], error: null },
      'invoices.select': { data: DRAFT, error: null },
      'invoices.update': { data: null, error: null },
    }
    const res = await saveInvoiceTotals('inv1')
    expect(res.ok).toBe(true)
    expect(res.data).toMatchObject({ subtotal: 8000, total_amount: 8000, status: 'draft' })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0].call).toBe('invoices.update')
    expect(state.writes[0].payload).toMatchObject({ subtotal: 8000, total_amount: 8000 })
  })

  it('leaves the stored total alone when the lines could not be read', async () => {
    state.answers = {
      'invoice_items.select': TIMEOUT,
      'invoice_expense_items.select': { data: [], error: null },
      'invoices.select': { data: DRAFT, error: null },
    }
    const res = await saveInvoiceTotals('inv1')
    expect(res).toEqual({ ok: false, error: 'canceling statement due to statement timeout' })
    // The old code totalled "no lines" and wrote 0 over the real total.
    expect(calls()).not.toContain('invoices.update')
  })

  it('leaves the stored total alone when the expenses could not be read', async () => {
    state.answers = {
      'invoice_items.select': { data: [{ total: 5000 }], error: null },
      'invoice_expense_items.select': TIMEOUT,
      'invoices.select': { data: DRAFT, error: null },
    }
    const res = await saveInvoiceTotals('inv1')
    expect(res.ok).toBe(false)
    expect(calls()).not.toContain('invoices.update')
  })

  it('says the line was added when only the re-total failed, so it is not added twice', async () => {
    state.answers = {
      'invoices.select': { data: DRAFT, error: null },
      // Count for the display order, then the re-total's read.
      'invoice_items.select': [{ data: null, error: null, count: 2 }, TIMEOUT],
      'invoice_items.insert': { data: { id: 'line9' }, error: null },
      'invoice_expense_items.select': { data: [], error: null },
    }
    const res = await addManualInvoiceLine('inv1', 'Printing', 1200)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^The line was added, but the invoice total could not be updated/)
    expect(calls()).toEqual(['invoice_items.insert'])
  })
})

describe('which tasks are already billed', () => {
  it('adds a finished task that is on no invoice', async () => {
    state.answers = {
      'invoices.select': { data: DRAFT, error: null },
      'tasks.select': { data: [TASK], error: null },
      'invoice_items.select': { data: [], error: null, count: 0 },
      'invoice_items.insert': { data: null, error: null },
      'invoice_expense_items.select': { data: [], error: null },
      'invoices.update': { data: null, error: null },
    }
    const res = await addTasksToInvoice('inv1', ['t1'])
    expect(res).toEqual({ ok: true, data: { added: 1 } })
    expect(calls()).toEqual(['invoice_items.insert', 'invoices.update'])
  })

  it('does not add a task that is on another live invoice', async () => {
    state.answers = {
      'invoices.select': { data: DRAFT, error: null },
      'tasks.select': { data: [TASK], error: null },
      'invoice_items.select': { data: [{ task_id: 't1', invoice: { status: 'sent' } }], error: null },
    }
    const res = await addTasksToInvoice('inv1', ['t1'])
    expect(res).toEqual({ ok: false, error: 'Those tasks are already on an invoice.' })
    expect(calls()).toEqual([])
  })

  it('adds nothing when the "already billed" lookup fails', async () => {
    state.answers = {
      'invoices.select': { data: DRAFT, error: null },
      'tasks.select': { data: [TASK], error: null },
      'invoice_items.select': TIMEOUT,
    }
    const res = await addTasksToInvoice('inv1', ['t1'])
    expect(res).toEqual({ ok: false, error: 'canceling statement due to statement timeout' })
    // The old code read the failure as "on no invoice" and billed the task again.
    expect(calls()).toEqual([])
  })

  it('does not say "already on an invoice" when the tasks could not be read', async () => {
    state.answers = {
      'invoices.select': { data: DRAFT, error: null },
      'tasks.select': TIMEOUT,
    }
    const res = await addTasksToInvoice('inv1', ['t1'])
    expect(res).toEqual({ ok: false, error: 'canceling statement due to statement timeout' })
  })

  it('does not list every task as missed when that lookup fails', async () => {
    state.answers = {
      'invoices.select': { data: { client_id: 'c1', billing_period_end: '2026-12-31', issue_date: '2026-12-31' }, error: null },
      'tasks.select': { data: [TASK], error: null },
      'invoice_items.select': TIMEOUT,
    }
    const res = await findMissedTasks('inv1')
    expect(res).toEqual({ ok: false, error: 'canceling statement due to statement timeout' })
  })
})

describe('Refresh from tasks', () => {
  const LINE = { id: 'line1', task_id: 't1', package_id: null, description: 'Poster', quantity: 1, unit_price: 5000, total: 5000, currency: 'INR' }

  it('does not offer to remove lines whose tasks could not be read', async () => {
    state.answers = {
      'invoices.select': { data: { client_id: 'c1', billing_period_end: '2026-12-31', issue_date: '2026-12-31' }, error: null },
      // First the missed-task search (nothing), then the read of the lines' own tasks (fails).
      'tasks.select': [{ data: [], error: null }, TIMEOUT],
      'invoice_items.select': { data: [LINE], error: null },
    }
    const res = await previewInvoiceRefresh('inv1')
    // The old code saw "task gone" and listed the line for removal.
    expect(res).toEqual({ ok: false, error: 'canceling statement due to statement timeout' })
  })

  it('reports a line change that did not save, after still re-totalling', async () => {
    const changed = { ...TASK, title: 'Poster v2', billing_amount: 6000, billing_amount_inr: 6000 }
    state.answers = {
      'invoices.select': { data: DRAFT, error: null },
      'invoice_items.select': { data: [LINE], error: null },
      'tasks.select': { data: [changed], error: null },
      'invoice_items.update': { data: null, error: { message: 'deadlock detected' } },
      'invoice_expense_items.select': { data: [], error: null },
      'invoices.update': { data: null, error: null },
    }
    const res = await applyInvoiceRefresh('inv1', { add: [], update: ['line1'], remove: [] })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Not every change was saved \(deadlock detected\)/)
    expect(calls()).toEqual(['invoice_items.update', 'invoices.update'])
  })
})

describe('changing an invoice the client already has', () => {
  const SENT = { ...DRAFT, status: 'sent' }
  const LINE = { id: 'line1', task_id: 't1', package_id: null, description: 'Poster', quantity: 1, unit_price: 5000, total: 5000, currency: 'INR' }
  const adding = () => ({
    'invoices.select': { data: SENT, error: null },
    'tasks.select': { data: [TASK], error: null },
    'invoice_items.select': { data: [], error: null, count: 0 },
    'invoice_items.insert': { data: null, error: null },
    'invoice_expense_items.select': { data: [], error: null },
    'invoices.update': { data: null, error: null },
  })

  it('marks the added tasks invoiced and writes the reason to the edit history', async () => {
    state.answers = adding()
    const res = await addTasksToInvoice('inv1', ['t1'], 'Missed in November')
    expect(res).toEqual({ ok: true, data: { added: 1 } })
    expect(calls()).toEqual(['invoice_items.insert', 'tasks.update', 'invoice_change_logs.insert', 'invoices.update'])
    expect(state.writes[2].payload).toMatchObject({ field_name: 'items_added', new_value: 'Poster', reason: 'Missed in November' })
  })

  it('says so when the reason did not reach the edit history', async () => {
    state.answers = { ...adding(), 'invoice_change_logs.insert': TIMEOUT }
    const res = await addTasksToInvoice('inv1', ['t1'], 'Missed in November')
    // The old code did not read this answer and said "1 task added".
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^The tasks were added, but the reason was not saved to the invoice's edit history/)
    expect(res.error).toMatch(/Do not repeat the change/)
    // The total is still brought up to date with the new line.
    expect(calls()).toContain('invoices.update')
  })

  it('says so when the added tasks could not be marked invoiced', async () => {
    state.answers = { ...adding(), 'tasks.update': TIMEOUT }
    const res = await addTasksToInvoice('inv1', ['t1'], 'Missed in November')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^The tasks were added, but the tasks were not marked invoiced/)
  })

  it('says so when a refresh could not write its reason', async () => {
    const changed = { ...TASK, title: 'Poster v2', billing_amount: 6000, billing_amount_inr: 6000 }
    state.answers = {
      'invoices.select': { data: SENT, error: null },
      'invoice_items.select': { data: [LINE], error: null },
      'tasks.select': { data: [changed], error: null },
      'invoice_items.update': { data: null, error: null },
      'invoice_change_logs.insert': TIMEOUT,
      'invoice_expense_items.select': { data: [], error: null },
      'invoices.update': { data: null, error: null },
    }
    const res = await applyInvoiceRefresh('inv1', { add: [], update: ['line1'], remove: [] }, 'Price corrected')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^The lines were changed, but the reason was not saved to the invoice's edit history/)
    expect(calls()).toEqual(['invoice_items.update', 'invoice_change_logs.insert', 'invoices.update'])
  })
})

describe('deleting an invoice', () => {
  const WITH_TASK = { id: 'inv1', status: 'draft', paid_amount: 0, cashbook_invoice_allocations: [], items: [{ task_id: 't1' }] }

  it('releases the tasks, then removes the links, the lines and the invoice', async () => {
    state.answers = { 'invoices.select': { data: WITH_TASK, error: null } }
    const res = await deleteInvoiceAction('inv1')
    expect(res).toEqual({ ok: true })
    expect(calls()).toEqual(['tasks.update', 'cashbook_invoice_allocations.delete', 'invoice_items.delete', 'invoices.delete'])
    expect(state.writes[0].payload).toEqual({ status: 'done' })
  })

  it('deletes nothing when its tasks cannot be released', async () => {
    state.answers = { 'invoices.select': { data: WITH_TASK, error: null }, 'tasks.update': TIMEOUT }
    const res = await deleteInvoiceAction('inv1')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Nothing was deleted: this invoice's tasks could not be released/)
    // The old code went on, and left the tasks marked invoiced with no invoice.
    expect(calls()).toEqual(['tasks.update'])
  })

  it('keeps the lines when the reversed Cash Book links cannot be removed', async () => {
    state.answers = { 'invoices.select': { data: WITH_TASK, error: null }, 'cashbook_invoice_allocations.delete': TIMEOUT }
    const res = await deleteInvoiceAction('inv1')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Nothing was deleted/)
    expect(calls()).not.toContain('invoice_items.delete')
    expect(calls()).not.toContain('invoices.delete')
  })

  it('does not say "not found" when the invoice could not be read', async () => {
    state.answers = { 'invoices.select': TIMEOUT }
    const res = await deleteInvoiceAction('inv1')
    expect(res).toEqual({ ok: false, error: 'canceling statement due to statement timeout' })
    expect(calls()).toEqual([])
  })

  it('still refuses an invoice with a live payment link', async () => {
    state.answers = { 'invoices.select': { data: { ...WITH_TASK, cashbook_invoice_allocations: [{ deleted_at: null }] }, error: null } }
    const res = await deleteInvoiceAction('inv1')
    expect(res).toEqual({ ok: false, error: 'Invoice has payments. Reverse them in the Cash Book first.' })
    expect(calls()).toEqual([])
  })
})

describe('folding a duplicate draft into this one', () => {
  const THIS = { client_id: 'c1', billing_period_start: '2026-12-01', billing_period_end: '2026-12-31', status: 'draft' }
  const DUPLICATE = [{ id: 'dup', invoice_number: 'INV-2612-002', paid_amount: 0 }]
  const NONE = { data: [], error: null, count: 0 }
  /** What the tables answer, call by call, up to the count of what is left on the duplicate. */
  const script = (left: Answer, move: Answer = { data: null, error: null }) => ({
    // 1 this invoice, 2 its duplicates, then the invoice rows the re-totals read.
    'invoices.select': [{ data: THIS, error: null }, { data: DUPLICATE, error: null }, { data: DRAFT, error: null }],
    'cashbook_invoice_allocations.select': { data: null, error: null, count: 0 },
    // 1 this invoice's lines, 2 the duplicate's, 3 the last display order, 4 what is left on the duplicate, then re-totals.
    'invoice_items.select': [NONE, { data: [{ id: 'l1', task_id: 't1', package_id: null }], error: null }, NONE, left, NONE],
    'invoice_expense_items.select': NONE,
    'invoice_items.update': move,
    'invoices.update': { data: null, error: null },
    'tasks.select': NONE,
    'cashbook_entries.select': NONE,
  })

  it('moves the lines over and deletes the emptied duplicate', async () => {
    state.answers = script({ data: null, error: null, count: 0 })
    const res = await serverResyncInvoiceTasks('inv1')
    expect(res.ok).toBe(true)
    expect(res.data?.merged).toEqual(['INV-2612-002'])
    expect(calls()).toContain('invoices.delete')
  })

  it('does not delete the duplicate when what is left on it could not be counted', async () => {
    state.answers = script({ data: null, error: { message: 'canceling statement due to statement timeout' }, count: null })
    const res = await serverResyncInvoiceTasks('inv1')
    expect(res.ok).toBe(true)
    // The old code read the failed count as zero and deleted the duplicate.
    expect(calls()).not.toContain('invoices.delete')
    expect(res.data?.merged).toEqual([])
  })

  it('keeps a duplicate whose line could not be moved, and does not call it folded in', async () => {
    state.answers = script({ data: null, error: null, count: 1 }, { data: null, error: { message: 'deadlock detected' } })
    const res = await serverResyncInvoiceTasks('inv1')
    expect(res.ok).toBe(true)
    expect(calls()).not.toContain('invoices.delete')
    // The old code still reported "Moved in the lines from INV-2612-002".
    expect(res.data?.merged).toEqual([])
    // Both drafts are re-totalled from what is really on them.
    expect(calls().filter(c => c === 'invoices.update')).toHaveLength(2)
  })
})

describe("the client's Service column rule", () => {
  it('says so when this invoice kept its own setting', async () => {
    state.answers = {
      'clients.update': { data: null, error: null },
      'invoices.update': { data: null, error: { message: 'deadlock detected' } },
    }
    const res = await setClientServiceColumnDefault('c1', true, 'inv1')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^The client's rule was saved, but this invoice still has its own setting \(deadlock detected\)/)
  })

  it('saves the rule and clears the invoice setting', async () => {
    state.answers = {}
    const res = await setClientServiceColumnDefault('c1', true, 'inv1')
    expect(res).toEqual({ ok: true, data: null })
    expect(calls()).toEqual(['clients.update', 'invoices.update'])
  })
})
