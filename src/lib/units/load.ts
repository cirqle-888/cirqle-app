import 'server-only'
/* eslint-disable @typescript-eslint/no-explicit-any -- rows arrive untyped from PostgREST: the generated
   database types are stale (see docs/PROFIT-SHARING-DESIGN.md F9), so each read is shaped by hand below. */

/**
 * Business units — read everything the engine needs (server-only).
 *
 * Income is Cirqle's own revenue only. Each invoice's composition (fees and
 * markups vs pass-through and tax) and the order a payment fills it in are the
 * company Profit Sharing module's own rules (lib/profit-sharing/composition),
 * so the two modules can never disagree about what a rupee was.
 *
 * Employees are read by CQID only — never a name.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { deriveComposition, laterOf, splitAllocations } from '@/lib/profit-sharing/composition'
import type { Composition, InvoiceAllocation, InvoiceRaw } from '@/lib/profit-sharing/types'
import { lastDayOfMonthISO, monthStartISO } from '@/lib/utils/local-date'
import {
  computeDepartmentShares, monthsBetween, type DeptConfig, type EngineCollection, type EngineEntry,
  type EngineInvoice, type EngineResult, type EntryTag, type RevenueBasis, type SplitPart, unitKind,
} from './engine'

type Admin = SupabaseClient<any, any, any>

const num = (v: unknown) => Number(v ?? 0) || 0
const day = (v: unknown) => String(v ?? '').slice(0, 10)

async function rows<T = any>(p: Promise<{ data: any[] | null; error?: any }>, what: string): Promise<T[]> {
  const r = await p
  if (r.error) throw new Error(`Could not read ${what}: ${r.error.message ?? r.error}`)
  return (r.data ?? []) as T[]
}

/** Has migration 20261127100000_business_units been applied? */
export async function isInstalled(admin: Admin): Promise<boolean> {
  const { error } = await admin.from('business_units').select('id').limit(1)
  return !error
}

export interface Lookups {
  /** Settings → Departments (service categories), with their brand. */
  categories: { id: string; name: string; brand: string | null; isActive: boolean }[]
  /** Cash Book categories, for the General rule. */
  cashbookCategories: { id: string; name: string; type: string | null; group: string | null }[]
  /** Active employees, by CQID. */
  employees: { id: string; cqid: string }[]
}

const ROLE_ORDER = { lead: 0, member: 1, staff: 2 } as const

export async function loadDepartments(admin: Admin): Promise<DeptConfig[]> {
  const [depts, partners, members] = await Promise.all([
    rows(fetchAll(admin.from('business_units').select('*').order('display_order').order('created_at')), 'units'),
    rows(fetchAll(admin.from('business_unit_partners').select('unit_id, employee_id, share_pct, display_order').order('display_order')), 'partners'),
    rows(fetchAll(admin.from('business_unit_members').select('unit_id, employee_id, role').order('unit_id')), 'teams'),
  ])
  const ids = [...new Set([...partners, ...members].map(p => p.employee_id as string))]
  const emps = ids.length
    ? await rows(fetchAllIn((chunk: string[]) => admin.from('employees').select('id, cqid').in('id', chunk), ids), 'CQIDs')
    : []
  const cqid = new Map(emps.map(e => [e.id as string, (e.cqid as string) ?? '']))
  return depts.map(d => ({
    id: d.id, name: d.name, slug: d.slug, kind: unitKind(d.kind),
    color: d.color ?? null,
    categoryIds: (d.category_ids ?? []) as string[],
    revenueBasis: (d.revenue_basis === 'invoiced' ? 'invoiced' : 'collected') as RevenueBasis,
    sharesGeneralCosts: !!d.shares_general_costs, teamSeesResults: !!d.team_sees_results,
    startsOn: day(d.starts_on), endsOn: d.ends_on ? day(d.ends_on) : null, isActive: !!d.is_active,
    partners: partners.filter(p => p.unit_id === d.id).map(p => ({
      employeeId: p.employee_id, cqid: cqid.get(p.employee_id) ?? '', sharePct: num(p.share_pct),
    })),
    members: members.filter(m => m.unit_id === d.id).map(m => ({
      employeeId: m.employee_id, cqid: cqid.get(m.employee_id) ?? '', role: (m.role === 'lead' || m.role === 'staff' ? m.role : 'member') as 'lead' | 'member' | 'staff',
    })).sort((x, y) => ROLE_ORDER[x.role] - ROLE_ORDER[y.role] || x.cqid.localeCompare(y.cqid)),
  }))
}

export async function loadGeneralCategoryIds(admin: Admin): Promise<string[]> {
  const { data } = await admin.from('business_unit_settings').select('general_category_ids').eq('id', 1).maybeSingle()
  return ((data as { general_category_ids?: string[] } | null)?.general_category_ids ?? []) as string[]
}

export async function loadLookups(admin: Admin): Promise<Lookups> {
  const [cats, brands, cbCats, emps] = await Promise.all([
    rows(fetchAll(admin.from('service_categories').select('id, name, brand_id, is_active, display_order').order('display_order').order('name')), 'departments'),
    rows(fetchAll(admin.from('brands').select('id, name').order('name')), 'brands').catch(() => []),
    rows(fetchAll(admin.from('cashbook_categories').select('id, name, type, category_group, is_active').order('display_order').order('name')), 'Cash Book categories'),
    rows(fetchAll(admin.from('employees').select('id, cqid, is_active').eq('is_active', true).order('cqid')), 'employees'),
  ])
  const brandName = new Map(brands.map(b => [b.id as string, b.name as string]))
  return {
    categories: cats.map(c => ({ id: c.id, name: c.name, brand: c.brand_id ? brandName.get(c.brand_id) ?? null : null, isActive: c.is_active !== false })),
    cashbookCategories: cbCats.filter(c => c.is_active !== false).map(c => ({ id: c.id, name: c.name, type: c.type ?? null, group: c.category_group ?? null })),
    employees: emps.filter(e => e.cqid).map(e => ({ id: e.id, cqid: e.cqid })),
  }
}

export interface SharesData {
  departments: DeptConfig[]
  months: string[]
  result: EngineResult
  generalCategoryIds: string[]
  /** Invoice id → assignment, for the controls. */
  assignments: Map<string, string | null>
  /** Every Cash Book entry read (the range, plus originals of reversals). */
  entries: EngineEntry[]
  /** Entry → its split across units, with how the shares were entered. */
  splits: Map<string, { parts: SplitPart[]; basis: 'percent' | 'amount' }>
  /** Entry → its tag (one unit / General / left out). */
  tags: Map<string, EntryTag>
}

/** Entry splits; none before migration 20261128120000_unit_entry_splits. */
export async function loadSplits(admin: Admin): Promise<Map<string, { parts: SplitPart[]; basis: 'percent' | 'amount' }>> {
  const { data, error } = await admin.from('business_unit_entry_splits').select('entry_id, unit_id, share, basis').order('entry_id')
  const out = new Map<string, { parts: SplitPart[]; basis: 'percent' | 'amount' }>()
  if (error) {
    if (error.code === 'PGRST205' || error.code === '42P01' || /does not exist|schema cache/i.test(error.message ?? '')) return out
    throw new Error(`Could not read Cash Book splits: ${error.message}`)
  }
  for (const r of (data ?? []) as { entry_id: string; unit_id: string; share: number | string; basis: string }[]) {
    const cur = out.get(r.entry_id) ?? { parts: [], basis: r.basis === 'amount' ? 'amount' as const : 'percent' as const }
    cur.parts.push({ unitId: r.unit_id, share: num(r.share) })
    out.set(r.entry_id, cur)
  }
  return out
}

/** What one invoice is made of, as read: its lines, the tasks on them, and its currency. */
export interface InvoiceRows {
  invoices: EngineInvoice[]
  compositions: Map<string, Composition>
  /** Invoice id → its currency. */
  currencyOf: Map<string, string | null>
  /** Every line, with the date of its task (null = no task, or a deleted one). */
  lines: { invoiceId: string; currency: string | null; total: number; taskId: string | null; taskOn: string | null }[]
}

/** Invoices by id, with Cirqle's own revenue on each and the service category of every line. */
export async function loadInvoices(
  admin: Admin, invoiceIds: string[], serviceCategory: ReadonlyMap<string, string | null>, assignments: ReadonlyMap<string, string | null>,
): Promise<InvoiceRows> {
  const byInvoice = <T>(table: string, cols: string, what: string) => invoiceIds.length
    ? rows<T>(fetchAllIn((chunk: string[]) => admin.from(table).select(cols).in('invoice_id', chunk), invoiceIds), what)
    : Promise.resolve([] as T[])
  const [invRows, itemRows, expenseRows, adRows] = await Promise.all([
    invoiceIds.length
      ? rows(fetchAllIn((chunk: string[]) => admin.from('invoices')
          .select('id, invoice_number, client_id, issue_date, status, exchange_rate, total_amount, total_amount_inr, currency, tax_amount, discount_amount, previous_balance, updated_at, client:clients(name)')
          .in('id', chunk), invoiceIds), 'invoices')
      : Promise.resolve([] as any[]),
    byInvoice<any>('invoice_items', 'invoice_id, total, currency, task_id, service_id', 'invoice lines'),
    byInvoice<any>('invoice_expense_items', 'invoice_id, markup_amount, original_amount_inr', 'invoice expenses'),
    byInvoice<any>('invoice_ad_spend_items', 'invoice_id, amount_inr', 'invoice ad spend'),
  ])
  const taskIds = [...new Set(itemRows.map(i => i.task_id).filter(Boolean) as string[])]
  const tasks = taskIds.length
    ? await rows(fetchAllIn((chunk: string[]) => admin.from('tasks').select('id, service_id, task_date, deleted_at').in('id', chunk), taskIds), 'tasks')
    : []
  const taskService = new Map(tasks.map(t => [t.id as string, (t.service_id as string | null) ?? null]))

  const sum = (list: any[], key: string) => {
    const m = new Map<string, number>()
    for (const r of list) m.set(r.invoice_id, (m.get(r.invoice_id) ?? 0) + num(r[key]))
    return m
  }
  const items = sum(itemRows, 'total'), markup = sum(expenseRows, 'markup_amount')
  const originals = sum(expenseRows, 'original_amount_inr'), adSpend = sum(adRows, 'amount_inr')

  const compositions = new Map<string, Composition>()
  const invoices: EngineInvoice[] = invRows.map(r => {
    const raw: InvoiceRaw = {
      id: r.id, clientId: r.client_id ?? null, status: r.status ?? '', exchangeRate: num(r.exchange_rate) || 1,
      totalAmount: num(r.total_amount), totalAmountInr: r.total_amount_inr == null ? null : num(r.total_amount_inr),
      taxAmount: num(r.tax_amount), discountAmount: num(r.discount_amount), previousBalance: num(r.previous_balance),
      updatedOn: r.updated_at ? day(r.updated_at) : null, itemsTotal: items.get(r.id) ?? 0, markupTotal: markup.get(r.id) ?? 0,
      adSpendInr: adSpend.get(r.id) ?? 0, expenseOriginalInr: originals.get(r.id) ?? 0,
    }
    const { composition } = deriveComposition(raw)
    compositions.set(r.id, composition)
    const lines = itemRows.filter(i => i.invoice_id === r.id).map(i => {
      const svc = i.service_id ?? (i.task_id ? taskService.get(i.task_id) ?? null : null)
      return { categoryId: svc ? serviceCategory.get(svc) ?? null : null, amount: num(i.total) }
    })
    const client = Array.isArray(r.client) ? r.client[0] : r.client
    return {
      id: r.id, number: r.invoice_number ?? null, clientId: r.client_id ?? null, clientName: client?.name ?? null,
      issueDate: r.issue_date ? day(r.issue_date) : null, status: r.status ?? '',
      ownInr: Math.max(0, composition.ownInr), totalInr: composition.totalInr, lines,
      override: assignments.has(r.id) ? { departmentId: assignments.get(r.id) ?? null } : undefined,
    }
  })
  const taskOn = new Map(tasks.filter(t => !t.deleted_at).map(t => [t.id as string, day(t.task_date)]))
  return {
    invoices, compositions,
    currencyOf: new Map(invRows.map(r => [r.id as string, (r.currency as string | null) ?? null])),
    lines: itemRows.map(i => ({
      invoiceId: i.invoice_id, currency: i.currency ?? null, total: num(i.total),
      taskId: i.task_id ?? null, taskOn: i.task_id ? taskOn.get(i.task_id) ?? null : null,
    })),
  }
}

/**
 * Compute every department from `fromMonth` (YYYY-MM, default: the earliest
 * agreement start) to `toMonth` (default: this month).
 */
export async function loadShares(admin: Admin, opts: {
  fromMonth?: string
  toMonth?: string
  /** Work units out even for months before they start (allocation needs every unit's revenue). */
  ignoreStart?: boolean
} = {}): Promise<SharesData> {
  // ── Everything that does not wait on anything else leaves together ──
  // This used to be twelve trips to the database in a row. Each read below is
  // started as soon as what it depends on is known, and collected further
  // down in the order the figures are worked out — the arithmetic is unchanged.
  // `early` keeps a read that fails from being reported as a stray rejection
  // before the line that awaits it; the failure is still thrown there.
  const early = <T>(p: Promise<T>): Promise<T> => { p.catch(() => undefined); return p }
  const thisMonth = monthStartISO(0).slice(0, 7)
  const rangeOf = (departments: DeptConfig[]) => {
    const earliest = departments.map(d => d.startsOn.slice(0, 7)).sort()[0] ?? thisMonth
    const fromMonth = opts.fromMonth ?? earliest
    const toMonth = opts.toMonth ?? (thisMonth >= fromMonth ? thisMonth : fromMonth)
    const [ty, tm] = toMonth.split('-').map(Number)
    return { fromMonth, toMonth, start: `${fromMonth}-01`, end: lastDayOfMonthISO(ty, tm) }
  }
  const departmentsReady = early(loadDepartments(admin))
  // With both months given the range is known now; otherwise it waits for the
  // departments (the earliest agreement start).
  const rangeReady = early(opts.fromMonth && opts.toMonth
    ? Promise.resolve(rangeOf([]))
    : departmentsReady.then(rangeOf))
  const baseReady = early(Promise.all([
    loadGeneralCategoryIds(admin),
    rows(fetchAll(admin.from('business_unit_entries').select('entry_id, unit_id, is_general, is_excluded').order('entry_id')), 'Cash Book tags'),
    rows(fetchAll(admin.from('business_unit_invoices').select('invoice_id, unit_id').order('invoice_id')), 'invoice assignments'),
    rows(fetchAll(admin.from('services').select('id, category_id').order('id')), 'services'),
    rows(fetchAll(admin.from('cashbook_categories').select('id, name').order('id')), 'Cash Book categories'),
    loadSplits(admin),
  ]))
  const allocReady = early(rows(fetchAll(admin.from('cashbook_invoice_allocations')
    .select('id, cashbook_entry_id, invoice_id, allocated_amount, created_at').is('deleted_at', null).order('id')), 'invoice payments'))
  const receiptsReady = early(allocReady.then(allocRows => {
    const receiptIds = [...new Set(allocRows.map(a => a.cashbook_entry_id as string))]
    return receiptIds.length
      ? rows(fetchAllIn((chunk: string[]) => admin.from('cashbook_entries').select('id, entry_date').is('deleted_at', null).in('id', chunk), receiptIds), 'receipts')
      : []
  }))
  const issuedReady = early(rangeReady.then(({ start, end }) =>
    rows(fetchAll(admin.from('invoices').select('id').gte('issue_date', start).lte('issue_date', end).order('id')), 'invoices')))
  // Cash Book entries in the range, the originals of any reversals, and which
  // of them were passed on to a client.
  const ENTRY_COLS = 'id, entry_date, type, amount_inr, description, category_id, client_id, employee_id, service_id, transfer_ref, reversal_of, is_billable, scope'
  const entriesReady = early(rangeReady.then(async ({ start, end }) => {
    const entryRows = await rows(fetchAll(admin.from('cashbook_entries').select(ENTRY_COLS)
      .is('deleted_at', null).gte('entry_date', start).lte('entry_date', end).order('id')), 'Cash Book')
    const missing = [...new Set(entryRows.map(e => e.reversal_of).filter((id): id is string => !!id && !entryRows.some(x => x.id === id)))]
    const originalsRows = missing.length
      ? await rows(fetchAllIn((chunk: string[]) => admin.from('cashbook_entries').select(ENTRY_COLS).is('deleted_at', null).in('id', chunk), missing), 'Cash Book originals')
      : []
    const allEntries = [...entryRows, ...originalsRows]
    const ids = allEntries.map(e => e.id as string)
    const [rebilled, wallet] = await Promise.all([
      ids.length ? rows(fetchAllIn((chunk: string[]) => admin.from('invoice_expense_items').select('cashbook_entry_id').in('cashbook_entry_id', chunk), ids), 'rebilled costs') : [],
      ids.length ? rows(fetchAllIn((chunk: string[]) => admin.from('ad_wallet_ledger').select('cashbook_entry_id').eq('direction', 'credit').is('deleted_at', null).in('cashbook_entry_id', chunk), ids), 'ad wallet').catch(() => []) : [],
    ])
    return { allEntries, rebilled, wallet }
  }))

  const departments = await departmentsReady
  const { fromMonth, toMonth, start, end } = rangeOf(departments)
  const months = monthsBetween(`${fromMonth}-01`, `${toMonth}-01`)

  const [generalCategoryIds, tagRows, assignRows, services, cbCats, splits] = await baseReady
  const serviceCategory = new Map(services.map(s => [s.id as string, (s.category_id as string | null) ?? null]))
  const cbCatName = new Map(cbCats.map(c => [c.id as string, c.name as string]))
  const tags = new Map<string, EntryTag>(tagRows.map(t => [t.entry_id, {
    departmentId: t.unit_id ?? null, isGeneral: !!t.is_general, isExcluded: !!t.is_excluded,
  }]))
  const assignments = new Map<string, string | null>(assignRows.map(a => [a.invoice_id as string, (a.unit_id as string | null) ?? null]))

  // ── Payments on invoices: every live allocation, dated by its receipt ──
  const allocRows = await allocReady
  const receiptIds = [...new Set(allocRows.map(a => a.cashbook_entry_id as string))]
  const receipts = await receiptsReady
  const receiptDate = new Map(receipts.map(r => [r.id as string, day(r.entry_date)]))
  const allocations: InvoiceAllocation[] = allocRows
    .filter(a => receiptDate.has(a.cashbook_entry_id))
    .map(a => ({ entryId: a.cashbook_entry_id, invoiceId: a.invoice_id, amountInr: num(a.allocated_amount), allocatedOn: day(a.created_at) }))

  // Invoices that matter: issued in the range, or paid in it.
  const paidInRange = new Set(allocations
    .filter(a => { const on = laterOf(receiptDate.get(a.entryId) ?? a.allocatedOn, a.allocatedOn); return on >= start && on <= end })
    .map(a => a.invoiceId))
  const issued = await issuedReady
  const invoiceIds = [...new Set([...issued.map(i => i.id as string), ...paidInRange, ...assignments.keys()])]

  const { invoices, compositions } = await loadInvoices(admin, invoiceIds, serviceCategory, assignments)

  const paymentParts = splitAllocations(allocations.filter(a => compositions.has(a.invoiceId)), receiptDate, compositions)
  const collections: EngineCollection[] = paymentParts.map(s => ({ invoiceId: s.invoiceId, entryId: s.entryId, on: s.recognisedOn, ownInr: s.ownInr }))

  // ── Cash Book entries in the range, and the originals of any reversals ──
  const { allEntries, rebilled, wallet } = await entriesReady
  const passIds = new Set([...rebilled, ...wallet].map(r => r.cashbook_entry_id as string))
  const receiptSet = new Set(receiptIds)

  const entries: EngineEntry[] = allEntries.map(e => ({
    id: e.id, date: day(e.entry_date), type: e.type === 'inflow' ? 'inflow' : 'outflow', amountInr: Math.abs(num(e.amount_inr)),
    description: e.description ?? null, categoryId: e.category_id ?? null,
    categoryName: e.category_id ? cbCatName.get(e.category_id) ?? null : null,
    serviceCategoryId: e.service_id ? serviceCategory.get(e.service_id) ?? null : null,
    clientId: e.client_id ?? null, employeeId: e.employee_id ?? null, reversalOf: e.reversal_of ?? null, isTransfer: !!e.transfer_ref,
    isInvoiceReceipt: receiptSet.has(e.id) || (e.type === 'inflow' && !!e.client_id && e.scope === 'client'),
    isPassThrough: passIds.has(e.id) || !!e.is_billable,
  }))

  const engineDepartments = opts.ignoreStart
    ? departments.map(d => (d.startsOn > start ? { ...d, startsOn: start } : d))
    : departments
  const result = computeDepartmentShares({
    departments: engineDepartments, months, invoices, collections, entries, tags, generalCategoryIds: new Set(generalCategoryIds),
    splits: new Map([...splits].map(([id, s]) => [id, s.parts])),
  })
  return { departments, months, result, generalCategoryIds, assignments, entries, splits, tags }
}

/** Invoices an admin can assign to a department, newest first (search by number or client name). */
export async function searchInvoices(admin: Admin, q: string): Promise<{ id: string; number: string | null; client: string | null; issueDate: string | null; totalInr: number; status: string }[]> {
  const term = q.trim().replace(/[%,()*]/g, ' ').trim().slice(0, 60)
  const base = () => admin.from('invoices')
    .select('id, invoice_number, issue_date, total_amount_inr, status, client:clients(name)')
    .not('status', 'in', '(draft,cancelled,void)')
    .order('issue_date', { ascending: false }).limit(25)
  let data: any[] = []
  if (!term) {
    const r = await base(); if (r.error) throw new Error(r.error.message); data = r.data ?? []
  } else {
    const { data: clients } = await admin.from('clients').select('id').ilike('name', `%${term}%`).limit(50)
    const clientIds = (clients ?? []).map((c: any) => c.id as string)
    const [byNumber, byClient] = await Promise.all([
      base().ilike('invoice_number', `%${term}%`),
      clientIds.length ? base().in('client_id', clientIds) : Promise.resolve({ data: [], error: null }),
    ])
    if (byNumber.error) throw new Error(byNumber.error.message)
    const seen = new Set<string>()
    data = [...(byNumber.data ?? []), ...((byClient as any).data ?? [])].filter(r => !seen.has(r.id) && seen.add(r.id))
      .sort((x, y) => String(y.issue_date ?? '').localeCompare(String(x.issue_date ?? ''))).slice(0, 25)
  }
  return data.map((r: any) => {
    const client = Array.isArray(r.client) ? r.client[0] : r.client
    return { id: r.id, number: r.invoice_number ?? null, client: client?.name ?? null, issueDate: r.issue_date ? day(r.issue_date) : null, totalInr: num(r.total_amount_inr), status: r.status ?? '' }
  })
}

export interface DeptWork {
  tasks: { id: string; number: string | null; title: string | null; client: string | null; service: string | null; status: string | null; date: string; billingInr: number }[]
  clients: { id: string; name: string; invoices: number; ownInr: number; tasks: number }[]
}

/** The department's tasks in a date range, by its service categories. */
export async function loadDeptTasks(admin: Admin, dept: DeptConfig, from: string, to: string): Promise<DeptWork['tasks']> {
  if (!dept.categoryIds.length) return []
  const svcs = await rows(fetchAll(admin.from('services').select('id, name, category_id').in('category_id', dept.categoryIds).order('id')), 'services')
  if (!svcs.length) return []
  const svcName = new Map(svcs.map(s => [s.id as string, s.name as string]))
  const list = await rows(fetchAllIn((chunk: string[]) => admin.from('tasks')
    .select('id, task_number, title, client_id, service_id, status, task_date, billing_amount_inr, client:clients(name)')
    .is('deleted_at', null).gte('task_date', from).lte('task_date', to).in('service_id', chunk), svcs.map(s => s.id)), 'tasks')
  return list.map(t => {
    const client = Array.isArray(t.client) ? t.client[0] : t.client
    return {
      id: t.id, number: t.task_number != null ? String(t.task_number) : null, title: t.title ?? null,
      client: client?.name ?? null, service: t.service_id ? svcName.get(t.service_id) ?? null : null,
      status: t.status ?? null, date: day(t.task_date), billingInr: num(t.billing_amount_inr),
    }
  }).sort((a, b) => b.date.localeCompare(a.date))
}

/** Task statuses that count as finished work: done, and done and billed or paid. */
export const DONE_TASK_STATUSES = ['done', 'invoiced', 'paid'] as const

/**
 * Finished tasks per unit, for the dashboard's Units box: how many, and what
 * they are worth (the task's billing amount, billed or not). A task belongs to
 * a unit by its service's category, as on the unit's own Work tab, and counts
 * by its task date. `windows` null = all time. Cancelled and deleted tasks are
 * left out.
 */
export async function loadDoneWorkByUnit(
  admin: Admin,
  units: { id: string; categoryIds: string[] }[],
  windows: { from: string; to: string }[] | null,
): Promise<Map<string, { count: number; valueInr: number }>> {
  const out = new Map<string, { count: number; valueInr: number }>()
  const categoryIds = [...new Set(units.flatMap(u => u.categoryIds))]
  if (!categoryIds.length) return out
  const svcs = await rows(fetchAll(admin.from('services').select('id, category_id').in('category_id', categoryIds).order('id')), 'services')
  if (!svcs.length) return out
  const categoryOf = new Map(svcs.map(s => [s.id as string, s.category_id as string]))
  const spans: ({ from: string; to: string } | null)[] = windows && windows.length ? windows : [null]
  const seen = new Set<string>()
  const lists = await Promise.all(spans.map(w => rows(fetchAllIn((chunk: string[]) => {
    let q = admin.from('tasks').select('id, service_id, billing_amount_inr')
      .is('deleted_at', null).in('status', [...DONE_TASK_STATUSES]).in('service_id', chunk)
    if (w) q = q.gte('task_date', w.from).lte('task_date', w.to)
    return q.order('id')
  }, svcs.map(s => s.id as string)), 'finished tasks')))
  const totals = new Map<string, { count: number; valueInr: number }>()
  for (const t of lists.flat()) {
    if (seen.has(t.id)) continue
    seen.add(t.id)
    const cat = categoryOf.get(t.service_id)
    if (!cat) continue
    const cur = totals.get(cat) ?? { count: 0, valueInr: 0 }
    cur.count += 1
    cur.valueInr += num(t.billing_amount_inr)
    totals.set(cat, cur)
  }
  for (const u of units) {
    const sum = { count: 0, valueInr: 0 }
    for (const c of new Set(u.categoryIds)) {
      const t = totals.get(c)
      if (t) { sum.count += t.count; sum.valueInr += t.valueInr }
    }
    out.set(u.id, sum)
  }
  return out
}
