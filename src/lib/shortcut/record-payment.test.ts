/**
 * A payment recorded through the iPhone Shortcut or the assistant connector
 * (both call recordPayment in ./actions).
 *
 * It writes a Cash Book inflow and marks invoices paid, with nobody looking at
 * a screen. Three things went wrong quietly:
 *   - the client was guessed: with "Corner" and two clients that contain it,
 *     the shorter name got the money and its invoices were marked paid;
 *   - a failed read of the invoices was taken as "nothing outstanding", so the
 *     money was saved as loose credit and the answer said it had worked;
 *   - when the invoices could not be marked, the answer was "failed" although
 *     the money was already in the Cash Book, which invites a second entry.
 *
 * The function runs against the REAL database client, with only the network
 * replaced by a small fake PostgREST that keeps rows in memory.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    /** Calls that fail, as "table.METHOD". */
    fail: new Set<string>(),
    /** Every write, in order: "cashbook_entries.POST" … */
    writes: [] as string[],
    rpc: [] as string[],
    lockError: null as string | null,
    fetch: null as unknown as typeof fetch,
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  state.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const parts = url.pathname.split('/')
    const table = parts.pop() as string
    const method = (init.method || 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    if (parts.pop() === 'rpc') {
      state.rpc.push(table)
      return json(`RCPT-${state.rpc.length}`)
    }
    const key = `${table}.${method}`
    if (method !== 'GET') state.writes.push(key)
    if (state.fail.has(key)) return json({ code: 'XX000', message: `${table} timed out` }, 500)
    const rows = (state.tables[table] ??= [])

    const tests: ((r: Row) => boolean)[] = []
    for (const [col, raw] of url.searchParams) {
      if (['select', 'order', 'limit', 'columns'].includes(col)) continue
      const op = raw.slice(0, raw.indexOf('.'))
      const value = raw.slice(raw.indexOf('.') + 1)
      if (op === 'eq') tests.push(r => r[col] != null && String(r[col]) === value)
      else if (op === 'ilike') {
        // LIKE as the database reads it: % (or PostgREST's *) is anything, _ is
        // one character, and a backslash makes the next character itself.
        let re = ''
        for (let i = 0; i < value.length; i++) {
          const ch = value[i]
          if (ch === '\\' && i + 1 < value.length) re += value[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          else if (ch === '%' || ch === '*') re += '.*'
          else if (ch === '_') re += '.'
          else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        }
        const like = new RegExp(`^${re}$`, 'is')
        tests.push(r => like.test(String(r[col] ?? '')))
      } else if (op === 'in') {
        const set = value.slice(1, -1).split(',').map(v => v.replace(/^"|"$/g, ''))
        tests.push(r => set.includes(String(r[col])))
      } else throw new Error(`fake PostgREST: filter not supported: ${col}=${raw}`)
    }
    let out = rows.filter(r => tests.every(t => t(r)))
    const order = url.searchParams.get('order')
    if (order) {
      const [col, dir] = order.split('.')
      out = [...out].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (dir === 'desc' ? -1 : 1))
    }
    const limit = url.searchParams.get('limit')
    if (limit) out = out.slice(0, Number(limit))
    const oneObject = (headers.get('Accept') || '').includes('vnd.pgrst.object+json')
    const answer = (list: Row[], status = 200) => {
      if (!oneObject) return json(list, status)
      return list.length === 1 ? json(list[0], status) : json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, 406)
    }

    if (method === 'POST') {
      const body = JSON.parse(String(init.body))
      const list = (Array.isArray(body) ? body : [body]) as Row[]
      const made = list.map((b, i) => ({ id: `${table}-new-${rows.length + i + 1}`, ...b }))
      rows.push(...made)
      return (headers.get('Prefer') || '').includes('return=representation') ? answer(made, 201) : new Response(null, { status: 201 })
    }
    return answer(out)
  }) as typeof fetch

  return state
})

vi.mock('@/lib/cashbook/lock', () => ({ cashbookLockError: vi.fn(async () => db.lockError) }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn() }))

import { createClient } from '@supabase/supabase-js'
import { recordPayment, type Admin } from './actions'

const admin = createClient('https://example.supabase.co', 'test-key', {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: (...args: Parameters<typeof fetch>) => db.fetch(...args) },
}) as unknown as Admin

const entries = () => db.tables.cashbook_entries
const allocations = () => db.tables.cashbook_invoice_allocations
const pay = (over: Parameters<typeof recordPayment>[1] = {}) =>
  recordPayment(admin, { client: 'Corner Shop', amount: 15000, date: '2026-12-20', ...over })

/**
 * Two clients whose names both contain "Corner". Corner Shop owes ₹10,000 (October)
 * and ₹8,000 (November, ₹2,000 already paid); it also has a draft and a paid invoice.
 */
beforeEach(() => {
  db.fail.clear(); db.writes.length = 0; db.rpc.length = 0; db.lockError = null
  db.tables = {
    clients: [
      { id: 'c-shop', name: 'Corner Shop', code: 'cs' },
      { id: 'c-annex', name: 'Corner Shop Annex', code: 'csa' },
      { id: 'c-bakery', name: 'Hill Bakery', code: 'hb' },
    ],
    bank_accounts: [{ id: 'bank-1', name: 'Main Current Account' }],
    cashbook_categories: [{ id: 'cat-inv', type: 'inflow', name: 'Invoice Payment' }, { id: 'cat-rent', type: 'outflow', name: 'Rent' }],
    invoices: [
      { id: 'inv-nov', client_id: 'c-shop', invoice_number: 'INV-0002', total_amount_inr: 8000, paid_amount_inr: 2000, status: 'partial', issue_date: '2026-11-10' },
      { id: 'inv-oct', client_id: 'c-shop', invoice_number: 'INV-0001', total_amount_inr: 10000, paid_amount_inr: 0, status: 'sent', issue_date: '2026-10-05' },
      { id: 'inv-draft', client_id: 'c-shop', invoice_number: 'INV-0003', total_amount_inr: 5000, paid_amount_inr: 0, status: 'draft', issue_date: '2026-09-01' },
      { id: 'inv-paid', client_id: 'c-shop', invoice_number: 'INV-0000', total_amount_inr: 3000, paid_amount_inr: 3000, status: 'paid', issue_date: '2026-08-01' },
      { id: 'inv-annex', client_id: 'c-annex', invoice_number: 'INV-0009', total_amount_inr: 20000, paid_amount_inr: 0, status: 'sent', issue_date: '2026-10-01' },
    ],
    cashbook_entries: [],
    cashbook_invoice_allocations: [],
  }
})

describe('recordPayment through the Shortcut and the connector', () => {
  it('records the money once and settles the oldest invoices first', async () => {
    const res = await pay()
    expect(res).toMatchObject({ ok: true, client: 'Corner Shop', amount: 15000, allocated: 15000, unallocated: 0 })
    expect(res.appliedTo).toEqual(['INV-0001 (₹10,000)', 'INV-0002 (₹5,000)'])
    expect(res.note).toBeUndefined()
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatchObject({ type: 'inflow', amount: 15000, client_id: 'c-shop', entry_date: '2026-12-20', invoice_id: null, category_id: 'cat-inv', receipt_number: 'RCPT-1' })
    expect(allocations().map(a => `${a.invoice_id}: ${a.allocated_amount}`)).toEqual(['inv-oct: 10000', 'inv-nov: 5000'])
  })

  it('never touches a draft or a paid invoice, and leaves what is over as credit', async () => {
    const res = await pay({ amount: 20000 })
    // ₹10,000 + ₹6,000 was owed on invoices the client has.
    expect(res).toMatchObject({ ok: true, allocated: 16000, unallocated: 4000, note: '₹4,000 left as unallocated credit.' })
    expect(allocations().map(a => a.invoice_id)).toEqual(['inv-oct', 'inv-nov'])
  })

  it('the exact name wins over a longer one that contains it', async () => {
    const res = await pay({ client: 'corner shop' })
    expect(res).toMatchObject({ ok: true, client: 'Corner Shop' })
    expect(entries()[0].client_id).toBe('c-shop')
  })

  it('takes a part of a name when only one client has it', async () => {
    const res = await pay({ client: 'Annex', amount: 1000 })
    expect(res).toMatchObject({ ok: true, client: 'Corner Shop Annex' })
    expect(allocations()).toEqual([expect.objectContaining({ invoice_id: 'inv-annex', allocated_amount: 1000 })])
  })

  it('finds the full name among many clients that contain it', async () => {
    // Twelve names that contain "Star" sort before "Star" itself, and the wider read stops at ten.
    for (let i = 1; i <= 12; i++) db.tables.clients.push({ id: `c-a${i}`, name: `A Star ${String(i).padStart(2, '0')}`, code: null })
    db.tables.clients.push({ id: 'c-star', name: 'Star', code: 'st' })
    const res = await pay({ client: 'star', amount: 700 })
    expect(res).toMatchObject({ ok: true, client: 'Star', unallocated: 700 })
    expect(entries()[0].client_id).toBe('c-star')

    const vague = await pay({ client: 'A Star', amount: 700 })
    expect(vague.ok).toBe(false)
    expect(vague.error).toBe('Nothing was recorded: more than one client matches "A Star" (A Star 01, A Star 02, A Star 03, A Star 04, A Star 05, A Star 06 and more). Give the full name.')
    expect(entries()).toHaveLength(1)
  })

  it('reads % and _ in a name as written, not as "anything"', async () => {
    db.tables.clients.push({ id: 'c-under', name: 'Mint_Leaf', code: null }, { id: 'c-x', name: 'MintXLeaf', code: null }, { id: 'c-pct', name: '50% Store', code: null }, { id: 'c-500', name: '500 Store', code: null })
    expect(await pay({ client: 'Mint_Leaf', amount: 10 })).toMatchObject({ ok: true, client: 'Mint_Leaf' })
    expect(await pay({ client: 'nt_Le', amount: 10 })).toMatchObject({ ok: true, client: 'Mint_Leaf' })
    expect(await pay({ client: '50% Store', amount: 10 })).toMatchObject({ ok: true, client: '50% Store' })
    expect(await pay({ client: '%', amount: 10 })).toMatchObject({ ok: true, client: '50% Store' })
    expect(entries().map(e => e.client_id)).toEqual(['c-under', 'c-under', 'c-pct', 'c-pct'])
  })

  it('a name saved with a stray space is still that name', async () => {
    db.tables.clients.push({ id: 'c-lake', name: 'Lake Studio ', code: null }, { id: 'c-lake2', name: 'Lake Studio Two', code: null })
    expect(await pay({ client: 'Lake Studio', amount: 10 })).toMatchObject({ ok: true, client: 'Lake Studio ' })
    expect(entries()[0].client_id).toBe('c-lake')
  })

  it('two clients with the very same name: nothing is recorded', async () => {
    db.tables.clients.push({ id: 'c-twin', name: 'Hill Bakery', code: null })
    const res = await pay({ client: 'Hill Bakery' })
    expect(res).toEqual({ ok: false, error: 'Nothing was recorded: more than one client matches "Hill Bakery" (Hill Bakery, Hill Bakery). Give the full name.' })
    expect(db.writes).toEqual([])
  })

  it('does not guess between two clients: nothing is recorded and both are named', async () => {
    const res = await pay({ client: 'Corner' })
    expect(res).toEqual({
      ok: false,
      error: 'Nothing was recorded: more than one client matches "Corner" (Corner Shop, Corner Shop Annex). Give the full name.',
    })
    expect(db.writes).toEqual([])
    expect(db.rpc).toEqual([])
  })

  it('says so when no client matches, or none is named', async () => {
    expect(await pay({ client: 'Lakeside' })).toEqual({ ok: false, error: 'Client "Lakeside" not found.' })
    expect(await pay({ client: '  ' })).toEqual({ ok: false, error: 'Say which client the payment is from.' })
    expect(db.writes).toEqual([])
  })

  it('records nothing when the clients cannot be read', async () => {
    db.fail.add('clients.GET')
    const res = await pay()
    expect(res).toEqual({ ok: false, error: 'Nothing was recorded: the clients could not be read (clients timed out). Try again.' })
    expect(db.writes).toEqual([])
  })

  it('records nothing when the invoices cannot be read: a failed read is not "nothing outstanding"', async () => {
    db.fail.add('invoices.GET')
    const res = await pay()
    expect(res).toEqual({ ok: false, error: 'Nothing was recorded: the invoices of Corner Shop could not be read (invoices timed out). Try again.' })
    expect(db.writes).toEqual([])
    // No receipt number was used up for a payment that was not saved.
    expect(db.rpc).toEqual([])
  })

  it('when the invoices cannot be marked, says the money IS saved and must not be recorded again', async () => {
    db.fail.add('cashbook_invoice_allocations.POST')
    const res = await pay()
    expect(res.ok).toBe(true)
    expect(res).toMatchObject({ client: 'Corner Shop', amount: 15000, allocated: 0, unallocated: 15000, appliedTo: [] })
    expect(res.note).toBe('It is saved in the Cash Book, but it could not be set against the invoices (cashbook_invoice_allocations timed out). Do not record it again: allocate it from the Cash Book.')
    expect(entries()).toHaveLength(1)
    expect(allocations()).toEqual([])
  })

  it('a client with nothing outstanding: the whole amount is credit', async () => {
    const res = await pay({ client: 'Hill Bakery', amount: 2500 })
    expect(res).toMatchObject({ ok: true, allocated: 0, unallocated: 2500, appliedTo: [], note: '₹2,500 left as unallocated credit.' })
    expect(db.writes).toEqual(['cashbook_entries.POST'])
  })

  it('sets the bank account it finds, and says so when the name matches none', async () => {
    const found = await pay({ bankAccount: 'main current' })
    expect(found.note).toBeUndefined()
    expect(entries()[0].bank_account_id).toBe('bank-1')

    const missing = await pay({ amount: 100, bankAccount: 'Savings' })
    expect(missing).toMatchObject({ ok: true, note: 'Bank account "Savings" was not found, so none is set on the entry.' })
    expect(entries()[1].bank_account_id).toBeNull()
  })

  it('refuses in a locked month before anything is read or written', async () => {
    db.lockError = 'December 2026 is locked in the Cash Book.'
    const res = await pay()
    expect(res).toEqual({ ok: false, error: 'December 2026 is locked in the Cash Book.' })
    expect(db.writes).toEqual([])
    expect(db.rpc).toEqual([])
  })

  it('refuses an amount that is not positive', async () => {
    expect(await pay({ amount: 0 })).toEqual({ ok: false, error: 'A positive amount is required.' })
    expect(await pay({ amount: -500 })).toEqual({ ok: false, error: 'A positive amount is required.' })
    expect(db.writes).toEqual([])
  })
})
