import { normalizeTaskTitle } from '@/lib/utils/title-case'
import { createAdminClient } from '@/lib/supabase/server'
import { aiParse, findClient, findService, normalizeDate } from '@/lib/ai/request-capture'
import { todayISO } from '@/lib/utils/local-date'
import { billTotals, normalizeItems } from '@/lib/cashbook/bill'
import { loadBrands } from '@/lib/brands/load'
import { cashbookLockError } from '@/lib/cashbook/lock'
import { autoLinkTaskPackage } from '@/lib/packages/auto-link'
import { fillTaskBilling } from '@/lib/tasks/fill-billing'
import { taskOwnerForClient } from '@/lib/brands/in-house-load'

/**
 * Quick-action handlers shared by the iOS Shortcuts API (`/api/shortcut`) and
 * the MCP server (`/api/mcp`). Both authenticate with a shared bearer token and
 * run on the service-role admin client, so there is no employee identity to
 * attribute writes to — rows land unattributed (see the `created_by` notes
 * below). Every handler returns `{ ok: true, ... }` or `{ ok: false, error }`
 * and never throws on a bad input.
 */

const today = () => todayISO()

export type Admin = ReturnType<typeof createAdminClient>

export async function nextTaskNumber(admin: Admin): Promise<number> {
  const { data } = await admin.from('tasks')
    .select('task_number').order('task_number', { ascending: false, nullsFirst: false }).limit(1).maybeSingle()
  return ((data?.task_number as number) ?? 0) + 1
}

// ── Action handlers ────────────────────────────────────────────────────────

export async function createRequest(admin: Admin, p: {
  title?: string; client?: string; notes?: string; service?: string; dueDate?: string
  /**
   * File it as NEW (unread by staff) instead of as something staff typed in
   * themselves. Used for items that arrive from outside, such as a WhatsApp
   * capture, so they show up in the inbox as waiting for a response.
   */
  unviewed?: boolean
  /** Links shown on the request, e.g. the original voice note or photo. */
  extraLinks?: { label: string; url: string }[]
}) {
  const title = normalizeTaskTitle(p.title)
  if (!title) return { ok: false, error: 'A title is required.' }
  const client = await findClient(admin, p.client)
  const service = await findService(admin, p.service)
  const now = new Date().toISOString()
  const { data, error } = await admin.from('task_requests').insert({
    source: 'manual',
    client_id: client?.id || null,
    submitter_name: client ? null : (p.client || null),
    title,
    description: (p.notes || '').trim() || null,
    service_id: service?.id || null,
    due_date: normalizeDate(p.dueDate),
    status: 'submitted',
    client_status: 'submitted',
    ...(p.unviewed
      ? { last_external_activity_at: now }   // arrived from outside → flag as "new"
      : { last_staff_viewed_at: now }),      // staff-created → don't self-flag as "new"
    ...(p.extraLinks?.length ? { extra_links: p.extraLinks.slice(0, 10) } : {}),
  }).select('id, ref_no, title').single()
  if (error) return { ok: false, error: error.message }
  const row = data as { id: string; ref_no: number | null; title: string }
  return {
    ok: true, kind: 'request',
    id: row.id,
    ref: `REQ-${String(row.ref_no ?? 0).padStart(4, '0')}`,
    title: row.title,
    client: client?.name || p.client || null,
    matchedClient: !!client,
  }
}

interface WaiverFields { is_billable?: boolean | null; no_charge_reason?: string | null; package_counts_as_service_id?: string | null }
/** The waiver and "counts as" fields to copy, only when set (older databases lack the columns). */
function waiverOf(t: WaiverFields): WaiverFields {
  return {
    ...(t.is_billable === false ? { is_billable: false } : {}),
    ...(t.is_billable === false && t.no_charge_reason ? { no_charge_reason: t.no_charge_reason } : {}),
    ...(t.package_counts_as_service_id ? { package_counts_as_service_id: t.package_counts_as_service_id } : {}),
  }
}

export async function duplicateTask(admin: Admin, p: { taskNumber?: number | string }) {
  const num = parseInt(String(p.taskNumber ?? '').replace(/^#/, ''), 10)
  if (isNaN(num)) return { ok: false, error: 'A valid taskNumber is required.' }
  const { data: src } = await admin.from('tasks')
    .select('*')
    .eq('task_number', num).is('deleted_at', null).maybeSingle()
  if (!src) return { ok: false, error: `Task #${num} not found.` }
  const tn = await nextTaskNumber(admin)
  const { data, error } = await admin.from('tasks').insert({
    task_number: tn,
    title: (src as any).title,
    description: (src as any).description,
    client_id: (src as any).client_id,
    // Internal brand work stays the same brand's.
    ...((src as any).brand_id && !(src as any).client_id ? { brand_id: (src as any).brand_id } : {}),
    service_id: (src as any).service_id,
    status: 'pending',
    billing_amount: (src as any).billing_amount,
    billing_amount_inr: (src as any).billing_amount_inr,
    currency: (src as any).currency,
    quantity: (src as any).quantity || 1,
    task_date: today(),
    // A waived task's copy stays waived; a "counts as" slot carries over.
    ...waiverOf(src as WaiverFields),
  }).select('id, task_number, title').single()
  if (error) return { ok: false, error: error.message }
  await autoLinkTaskPackage(admin, (data as { id: string }).id)
  return { ok: true, kind: 'task', taskNumber: (data as any).task_number, title: (data as any).title, duplicatedFrom: num }
}

export async function createTask(admin: Admin, p: { title?: string; client?: string; service?: string; amount?: number; date?: string; qty?: number }) {
  const title = (p.title || '').trim()
  if (!title) return { ok: false, error: 'A title is required.' }
  const client = await findClient(admin, p.client)
  const service = await findService(admin, p.service)
  const qty = Number(p.qty) > 0 ? Number(p.qty) : 1
  // An explicit amount (a unit price in INR, 0 included) wins. Otherwise the
  // task is priced exactly as the app prices it (fillTaskBilling: client
  // matrix, then service default, in its currency, by pricing type).
  const raw = p.amount as unknown
  const explicit = raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))
  const amount = explicit ? Number(raw) * qty : 0
  // A brand's in-house client → the brand's internal work, never invoiced.
  const owner = await taskOwnerForClient(admin, client?.id || null)
  const tn = await nextTaskNumber(admin)
  const { data, error } = await admin.from('tasks').insert({
    task_number: tn,
    title: normalizeTaskTitle(title),
    ...owner,
    service_id: service?.id || null,
    status: 'pending',
    billing_amount: amount,
    billing_amount_inr: amount,
    currency: 'INR',
    quantity: qty,
    task_date: normalizeDate(p.date) || today(),
  }).select('id, task_number, title').single()
  if (error) return { ok: false, error: error.message }
  const id = (data as { id: string }).id
  let total = amount
  if (!explicit && service) {
    await fillTaskBilling(id, owner.client_id, service.id, qty)
    const { data: priced } = await admin.from('tasks').select('billing_amount_inr').eq('id', id).maybeSingle()
    total = Number((priced as { billing_amount_inr?: number | null } | null)?.billing_amount_inr ?? 0)
  }
  // A package task must not also bill on its own — see lib/packages/auto-link.
  await autoLinkTaskPackage(admin, id)
  return { ok: true, kind: 'task', taskNumber: (data as any).task_number, title: (data as any).title, client: client?.name || null, amount: total }
}

export interface ExpenseInput {
  amount?: number
  description?: string
  category?: string
  date?: string
  /** Brand name, short code or slug. Omitted = the default brand (Cirqle Works). */
  brand?: string
  /** Department (service category) name. Its brand applies when no brand is given. */
  department?: string
  vendor?: string
  discount?: number
  line_items?: { name?: string; qty?: number; rate?: number; amount?: number; category?: string; reusable?: boolean }[]
}

export async function createExpense(admin: Admin, p: ExpenseInput) {
  // With line items the bill decides the amount: paid = items − discount.
  const items = normalizeItems((p.line_items ?? []).map(i => ({ ...i, is_reusable: i.reusable === true })))
  const totals = billTotals(items, p.discount)
  const amount = items.length ? totals.paid : Number(p.amount)
  if (!amount || amount <= 0) return { ok: false, error: 'A positive amount (or line items that add up to one) is required.' }

  // Brand by name / short code / slug. No brand = the default, as before.
  let brandId: string | null = null, brandName: string | null = null
  if (p.brand?.trim()) {
    const want = p.brand.trim().toLowerCase()
    const brands = await loadBrands(admin, { activeOnly: true })
    const hit = brands.find(b => [b.name, b.slug, b.short_code ?? ''].some(v => v.toLowerCase() === want))
      ?? brands.find(b => b.name.toLowerCase().includes(want))
    if (!hit) return { ok: false, error: `Brand "${p.brand}" not found. Brands: ${brands.map(b => b.name).join(', ') || 'none'}.` }
    brandName = hit.name
    if (!hit.is_default) brandId = hit.id
  }

  // Department by name (needs migration 20261212100000 to be stored).
  let departmentId: string | null = null, departmentName: string | null = null
  if (p.department?.trim()) {
    const { data: depts } = await admin.from('service_categories').select('id, name').eq('is_active', true)
    const want = p.department.trim().toLowerCase()
    const all = (depts ?? []) as { id: string; name: string }[]
    const hit = all.find(d => d.name.toLowerCase() === want) ?? all.find(d => d.name.toLowerCase().includes(want))
    if (!hit) return { ok: false, error: `Department "${p.department}" not found. Departments: ${all.map(d => d.name).join(', ') || 'none'}.` }
    departmentId = hit.id; departmentName = hit.name
  }

  // Match an EXPENSE category by name (exact first, then the shortest partial
  // match); if none, leave null → shows as uncategorized/pending to complete later.
  let categoryId: string | null = null, categoryName: string | null = null
  if (p.category?.trim()) {
    const want = p.category.trim().toLowerCase()
    const { data: cats } = await admin.from('cashbook_categories')
      .select('id, name').eq('type', 'outflow').ilike('name', `%${p.category.trim()}%`).limit(20)
    const all = (cats ?? []) as { id: string; name: string }[]
    const cat = all.find(c => c.name.toLowerCase() === want) ?? [...all].sort((a, b) => a.name.length - b.name.length)[0]
    if (cat) { categoryId = cat.id; categoryName = cat.name }
  }
  const d = normalizeDate(p.date) || today()
  const lockErr = await cashbookLockError(admin, [d])
  if (lockErr) return { ok: false, error: lockErr }
  const description = (p.description || '').trim() || (items.length ? items.map(i => i.name).join(', ').slice(0, 200) : '')
  // No `created_by`: this route authenticates with a single shared
  // SHORTCUT_API_TOKEN, so there is no employee identity in the request to
  // attribute to. Rows land unattributed and earn nobody the per-entry
  // ownership rate. Per-user tokens would be the prerequisite for changing that.
  const { data, error } = await admin.from('cashbook_entries').insert({
    type: 'outflow',
    category_id: categoryId,
    bank_account_id: null,
    amount,
    currency: 'INR',
    amount_inr: amount,
    exchange_rate: 1,
    rate_source: 'manual',
    rate_date: d,
    entry_date: d,
    description: description || null,
    reference: 'Shortcut',
    invoice_id: null,
    client_id: null,
    // A brand's own cost is company money; an unbranded call is left as before.
    ...(brandId ? { brand_id: brandId, scope: 'company' } : {}),
    ...(departmentId ? { department_id: departmentId, scope: 'company' } : {}),
  }).select('id').single()
  if (error) return { ok: false, error: error.message }
  const id = (data as { id: string }).id

  // Bill detail (needs migration 20261211120000). The expense is already
  // saved, so a failure here is reported in the note, not as an error.
  let billNote: string | undefined
  if (items.length || p.vendor?.trim()) {
    const { error: billErr } = await admin.from('cashbook_entries').update({
      vendor: p.vendor?.trim().slice(0, 160) || null,
      bill_amount: items.length ? totals.billTotal : null,
      discount: items.length && totals.discount ? totals.discount : null,
    }).eq('id', id)
    const { error: itemErr } = billErr || !items.length ? { error: billErr } : await admin.from('cashbook_entry_items').insert(
      items.map((it, i) => ({
        cashbook_entry_id: id, position: i, name: it.name.slice(0, 200), qty: it.qty, rate: it.rate,
        amount: it.amount, category: it.category?.slice(0, 60) ?? null, is_reusable: !!it.is_reusable,
      })))
    if (billErr || itemErr) billNote = 'The amount was saved, but the line items could not be stored.'
  }

  const pending = !categoryId || !description
  const note = [pending ? 'Saved as incomplete — add category/description in Cash Book.' : null, billNote].filter(Boolean).join(' ') || undefined
  return { ok: true, kind: 'expense', id, amount, category: categoryName, pending, note,
    brand: brandName, department: departmentName, items: items.length, bill_total: items.length ? totals.billTotal : undefined,
    discount: items.length ? totals.discount : undefined }
}

type PaymentClient = { id: string; name: string; code?: string | null }

/**
 * The client a payment is from. A payment marks invoices paid, so the name is
 * never guessed: it is the client with exactly this name, or the only client
 * whose name contains these words. With several candidates nothing is recorded
 * and they are named back. (Requests and tasks keep the looser findClient,
 * which takes the shortest name that contains the words.)
 */
async function clientForPayment(admin: Admin, name?: string): Promise<{ client: PaymentClient } | { error: string }> {
  const q = (name || '').trim()
  if (!q) return { error: 'Say which client the payment is from.' }
  const unread = (message: string) => ({ error: `Nothing was recorded: the clients could not be read (${message}). Try again.` })
  // In a LIKE pattern % and _ stand for "anything"; in a name they are just characters.
  const text = q.replace(/[\\%_]/g, c => `\\${c}`)
  // The client with exactly this name, in any letter case. Asked for on its
  // own: among many clients that contain the words it need not be in the
  // first ten of the wider read below.
  const exact = await admin.from('clients').select('id, name, code').ilike('name', text).limit(2)
  if (exact.error) return unread(exact.error.message)
  if (exact.data?.length === 1) return { client: exact.data[0] as PaymentClient }
  const { data, error } = await admin.from('clients').select('id, name, code').ilike('name', `%${text}%`).order('name').limit(10)
  if (error) return unread(error.message)
  const rows = (data ?? []) as PaymentClient[]
  if (!rows.length) return { error: `Client "${q}" not found.` }
  // A name saved with a stray space around it is still that name.
  const same = rows.filter(r => r.name.trim().toLowerCase() === q.toLowerCase())
  if (same.length === 1) return { client: same[0] }
  if (rows.length === 1) return { client: rows[0] }
  const names = rows.slice(0, 6).map(r => r.name).join(', ')
  return { error: `Nothing was recorded: more than one client matches "${q}" (${names}${rows.length > 6 ? ' and more' : ''}). Give the full name.` }
}

export async function recordPayment(admin: Admin, p: { client?: string; amount?: number; date?: string; bankAccount?: string }) {
  const amount = Number(p.amount)
  if (!amount || amount <= 0) return { ok: false, error: 'A positive amount is required.' }
  const found = await clientForPayment(admin, p.client)
  if ('error' in found) return { ok: false, error: found.error }
  const client = found.client
  const d = normalizeDate(p.date) || today()
  const lockErr = await cashbookLockError(admin, [d])
  if (lockErr) return { ok: false, error: lockErr }

  // Optional bank account by name.
  let bankAccountId: string | null = null
  let bankNote: string | undefined
  if (p.bankAccount?.trim()) {
    const { data: ba } = await admin.from('bank_accounts').select('id').ilike('name', `%${p.bankAccount.trim()}%`).limit(1).maybeSingle()
    bankAccountId = ba?.id || null
    if (!bankAccountId) bankNote = `Bank account "${p.bankAccount.trim()}" was not found, so none is set on the entry.`
  }

  // The invoices this payment can settle, oldest first. Read BEFORE anything
  // is saved: a failed read is not "nothing outstanding". It used to be taken
  // that way, so the money was saved as loose credit, the invoices stayed
  // unpaid and the answer said it had worked.
  const { data: invoices, error: invErr } = await admin.from('invoices')
    .select('id, invoice_number, total_amount_inr, total_amount, paid_amount_inr, paid_amount, status, issue_date')
    .eq('client_id', client.id)
    // Only invoices the client has actually been sent — never drafts or bad debt.
    .in('status', ['sent', 'partial', 'overdue'])
    .order('issue_date', { ascending: true })
  if (invErr) return { ok: false, error: `Nothing was recorded: the invoices of ${client.name} could not be read (${invErr.message}). Try again.` }

  // Filed under the invoice-payment income category and numbered like a
  // receipt typed into the app (both best-effort: null if not found).
  const { data: payCat } = await admin.from('cashbook_categories')
    .select('id').eq('type', 'inflow').ilike('name', '%invoice%').limit(1).maybeSingle()
  let receiptNumber: string | null = null
  try {
    const { data: rcpt } = await admin.rpc('generate_receipt_number', {
      p_entry_date: d, p_client_code: client.code?.toUpperCase() || null,
    })
    receiptNumber = (rcpt as string | null) || null
  } catch { /* numbered later from the Cash Book */ }

  // Inflow entry WITHOUT invoice_id (so the auto-allocate trigger doesn't fire);
  // we FIFO-allocate across the client's outstanding invoices ourselves.
  // No `created_by` — shared-token route, no employee identity to attribute to.
  const { data: entry, error: entryErr } = await admin.from('cashbook_entries').insert({
    type: 'inflow',
    category_id: (payCat as { id: string } | null)?.id ?? null,
    receipt_number: receiptNumber,
    bank_account_id: bankAccountId,
    amount,
    currency: 'INR',
    amount_inr: amount,
    exchange_rate: 1,
    rate_source: 'manual',
    rate_date: d,
    entry_date: d,
    description: `Payment received — ${client.name}`,
    reference: 'Shortcut',
    invoice_id: null,
    client_id: client.id,
  }).select('id').single()
  if (entryErr) return { ok: false, error: entryErr.message }

  let remaining = amount
  const allocations: { cashbook_entry_id: string; invoice_id: string; allocated_amount: number }[] = []
  const applied: string[] = []
  for (const inv of invoices || []) {
    if (remaining <= 0.01) break
    const total = Number((inv as any).total_amount_inr ?? (inv as any).total_amount ?? 0)
    const paid = Number((inv as any).paid_amount_inr ?? (inv as any).paid_amount ?? 0)
    const due = total - paid
    if (due <= 0.01) continue
    const alloc = Math.round(Math.min(due, remaining) * 100) / 100
    allocations.push({ cashbook_entry_id: (entry as any).id, invoice_id: (inv as any).id, allocated_amount: alloc })
    applied.push(`${(inv as any).invoice_number} (₹${alloc.toLocaleString('en-IN')})`)
    remaining = Math.round((remaining - alloc) * 100) / 100
  }
  if (allocations.length) {
    // Each allocation insert fires the trigger that updates the invoice's paid_amount + status.
    const { error: allocErr } = await admin.from('cashbook_invoice_allocations').insert(allocations)
    if (allocErr) {
      // The money IS in the Cash Book. Answering "failed" made the caller (a
      // person, or an assistant that retries by itself) record it a second time.
      return {
        ok: true, kind: 'payment', client: client.name, amount,
        allocated: 0, unallocated: amount, appliedTo: [] as string[],
        note: [
          `It is saved in the Cash Book, but it could not be set against the invoices (${allocErr.message}). Do not record it again: allocate it from the Cash Book.`,
          bankNote,
        ].filter(Boolean).join(' '),
      }
    }
  }
  return {
    ok: true, kind: 'payment', client: client.name, amount,
    allocated: amount - remaining, unallocated: remaining,
    appliedTo: applied,
    note: [
      remaining > 0.01 ? `₹${remaining.toLocaleString('en-IN')} left as unallocated credit.` : null,
      bankNote,
    ].filter(Boolean).join(' ') || undefined,
  }
}


/** AI-parse free text into a request, then file it in the Requests inbox. */
export async function createRequestFromText(admin: Admin, text: string) {
  const t = (text || '').trim()
  if (!t) return { ok: false as const, error: 'text is required.' }
  const parsed = await aiParse(t)
  const result = await createRequest(admin, {
    title: parsed.title || t.slice(0, 80), client: parsed.client, service: parsed.service, dueDate: parsed.dueDate, notes: t,
  })
  return result.ok ? { ...result, parsed } : result
}
