'use server'

/**
 * Invoice server actions — write operations that need server-side access.
 *
 * recordInvoicePayment: records a payment AND auto-creates a matching cashbook
 * inflow entry so the payment appears immediately on the Cashbook page.
 */

import { revalidatePath } from 'next/cache'
import { loadCurrentUser, requireAnyPermission, requirePermission, requireReadPermission } from '@/lib/permissions/check'
import { financialVisibility, stripInvoiceList } from '@/lib/permissions/strip'
import { PERMS, RECORD_PAYMENT_PERMS } from '@/lib/permissions/keys'
import { recordPayment } from '@/lib/finance/record-payment'
import type { RecordInvoicePaymentInput } from '@/lib/finance/record-payment'
import { createAdminClient } from '@/lib/supabase/admin'
import { syncDraftInvoices, syncDraftInvoiceExpenses } from '@/lib/sync/integrity'
import { syncInvoicePackageLines } from '@/lib/packages/sync-invoice'
import { planDraftMerge } from '@/lib/invoices/merge-drafts'
import { ADD_LINES_OPEN, ADD_LINES_WITH_REASON, monthStart, pickCovering } from '@/lib/invoices/covering'
import type { CoveringRow } from '@/lib/invoices/covering'
import { round2 as r2 } from '@/lib/calculations/currency'
import type {
  MissedTask, InvoiceRefreshPreview,
  BilledTaskMap, CoveringInvoiceMap,
} from '@/lib/invoices/missed-tasks'
import { statusChangeBlocked } from '@/lib/invoices/status-change'
import { addDaysISO, todayISO } from '@/lib/utils/local-date'
import { computeInvoiceTotals, deriveInvoiceStatus, type InvoiceTotals } from '@/lib/invoices/totals'
import { diffInvoiceAgainstTasks, stripDiffPrices, taskLineTotal, type RefreshLine, type RefreshTask } from '@/lib/invoices/refresh-diff'

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
}

/**
 * A `'use server'` module may only EXPORT async functions. A re-export such as
 * `export type { RecordInvoicePaymentInput }` survives the server-actions
 * transform as a value reference, so the whole module blew up at evaluation
 * with `ReferenceError: RecordInvoicePaymentInput is not defined` — every
 * recordInvoicePayment() call 500'd and the Record Payment button hung.
 * Types belong in the module that defines them: import
 * `RecordInvoicePaymentInput` from '@/lib/finance/record-payment' directly.
 *
 * `employeeId` is deliberately NOT part of the caller's input: it is resolved
 * from the session so a client cannot attribute a payment to someone else.
 */
type RecordInvoicePaymentArgs = Omit<RecordInvoicePaymentInput, 'employeeId'>

export async function recordInvoicePayment(
  input: RecordInvoicePaymentArgs,
): Promise<ActionResult<{ paymentId: string; cashbookEntryId: string | null; receiptNumber: string | null }> & { warning?: string }> {
  const guard = await requireAnyPermission(RECORD_PAYMENT_PERMS)
  if (!guard.ok) return { ok: false, error: guard.error }

  // A throw here (missing service-role key, DB connection error) would reject on
  // the client as an opaque server-action failure and leave the Record Payment
  // button stuck on "Saving…". Convert it into a readable ActionResult instead.
  let result
  try {
    result = await recordPayment({ ...input, employeeId: guard.employeeId ?? null })
  } catch (err) {
    console.error('[recordInvoicePayment] threw:', err)
    return { ok: false, error: err instanceof Error ? err.message : 'Payment could not be recorded' }
  }
  if (!result.ok) {
    return { ok: false, error: result.error }
  }

  revalidatePath('/dashboard/invoices')
  revalidatePath('/dashboard/cashbook')

  return result
}

export async function serverResyncInvoiceTasks(
  invoiceId: string,
): Promise<ActionResult<{ syncedTasks: number; feeLines: number; merged: string[] }>> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  
  const { data: inv } = await admin.from('invoices')
    .select('client_id, billing_period_start, billing_period_end, status')
    .eq('id', invoiceId).single()
    
  if (!inv) return { ok: false, error: 'Invoice not found' }
  if (inv.status !== 'draft') return { ok: false, error: 'Only draft invoices can be resynced' }
  if (!inv.billing_period_start || !inv.billing_period_end) return { ok: false, error: 'Invoice is missing billing period dates' }

  // First fold in any duplicate draft for the same client and month (the "-2"
  // the trigger used to start while this one was Reviewed). Otherwise the
  // per-task sync below sees those tasks as invoiced and leaves them there.
  const merged = await mergeDuplicateDrafts(admin, invoiceId, inv.client_id, inv.billing_period_start)

  const { data: items } = await admin.from('invoice_items')
    .select('task_id')
    .eq('invoice_id', invoiceId)
    .not('task_id', 'is', null)
    
  const currentTaskIds = (items || []).map(i => i.task_id as string)

  const { data: periodTasks } = await admin.from('tasks')
    .select('id')
    .eq('client_id', inv.client_id)
    .gte('task_date', inv.billing_period_start)
    .lte('task_date', inv.billing_period_end)
    
  const possibleTaskIds = (periodTasks || []).map(t => t.id)
  
  const allIds = Array.from(new Set([...currentTaskIds, ...possibleTaskIds]))
  
  for (const tid of allIds) {
    await syncDraftInvoices(tid)
  }

  // Also sync expenses for the period
  const { data: expItems } = await admin.from('invoice_expense_items')
    .select('cashbook_entry_id')
    .eq('invoice_id', invoiceId)
    .not('cashbook_entry_id', 'is', null)
    
  const currentExpIds = (expItems || []).map(i => i.cashbook_entry_id as string)
  
  const { data: periodExps } = await admin.from('cashbook_entries')
    .select('id')
    .eq('client_id', inv.client_id)
    .eq('type', 'outflow')
    .is('deleted_at', null)
    .gte('entry_date', inv.billing_period_start)
    .lte('entry_date', inv.billing_period_end)
    
  const possibleExpIds = (periodExps || []).map(e => e.id)
  
  const allExpIds = Array.from(new Set([...currentExpIds, ...possibleExpIds]))
  
  for (const eid of allExpIds) {
    await syncDraftInvoiceExpenses(eid)
  }

  // Packages LAST, deliberately. The per-task sync above re-adds a line for
  // every done task, including ones a package covers; this then collapses those
  // back into the single fee line. Running it earlier would have the task sync
  // undo it.
  let feeLines = 0
  try {
    const pkg = await syncInvoicePackageLines(admin, invoiceId)
    feeLines = pkg.feeLines
  } catch { /* best-effort: never fail a resync over package lines */ }

  revalidatePath('/dashboard/invoices')
  return { ok: true, data: { syncedTasks: allIds.length + allExpIds.length, feeLines, merged } }
}

/**
 * Move every line of another DRAFT for this client and billing month onto
 * `invoiceId`, then delete the emptied duplicate. Returns the invoice numbers
 * folded in. A duplicate with money against it (a payment or a cashbook
 * allocation) is left alone — that needs a person, not a resync.
 */
async function mergeDuplicateDrafts(
  admin: ReturnType<typeof createAdminClient>,
  invoiceId: string,
  clientId: string | null,
  periodStart: string,
): Promise<string[]> {
  if (!clientId) return []
  const { data: siblings } = await admin.from('invoices')
    .select('id, invoice_number, paid_amount')
    .eq('client_id', clientId)
    .eq('billing_period_start', periodStart)
    .eq('status', 'draft')
    .neq('id', invoiceId)
  if (!siblings?.length) return []

  const merged: string[] = []
  let touched = false
  for (const sib of siblings) {
    if (Number(sib.paid_amount || 0) > 0) continue
    const { count: allocs } = await admin.from('cashbook_invoice_allocations')
      .select('id', { count: 'exact', head: true }).eq('invoice_id', sib.id)
    if (allocs) continue

    const [tLines, tExps, sLines, sExps] = await Promise.all([
      admin.from('invoice_items').select('id, task_id, package_id').eq('invoice_id', invoiceId),
      admin.from('invoice_expense_items').select('id, cashbook_entry_id').eq('invoice_id', invoiceId),
      admin.from('invoice_items').select('id, task_id, package_id').eq('invoice_id', sib.id),
      admin.from('invoice_expense_items').select('id, cashbook_entry_id').eq('invoice_id', sib.id),
    ])
    if (tLines.error || tExps.error || sLines.error || sExps.error) continue
    const plan = planDraftMerge(
      { lines: tLines.data || [], expenses: tExps.data || [] },
      { lines: sLines.data || [], expenses: sExps.data || [] },
    )

    const { data: tail } = await admin.from('invoice_items').select('display_order')
      .eq('invoice_id', invoiceId).order('display_order', { ascending: false }).limit(1)
    let order = (tail?.[0]?.display_order ?? -1) + 1

    // Drops first, so a move never collides on (invoice_id, task_id). The
    // first write that fails stops the fold for this duplicate: it keeps what
    // is still on it, is not deleted and is not reported as folded in.
    touched = true
    let failed = false
    if (plan.dropLines.length) {
      const { error } = await admin.from('invoice_items').delete().in('id', plan.dropLines)
      if (error) failed = true
    }
    if (!failed && plan.dropExpenses.length) {
      const { error } = await admin.from('invoice_expense_items').delete().in('id', plan.dropExpenses)
      if (error) failed = true
    }
    if (!failed) {
      for (const id of plan.moveLines) {
        const { error } = await admin.from('invoice_items').update({ invoice_id: invoiceId, display_order: order++ }).eq('id', id)
        if (error) { failed = true; break }
      }
    }
    if (!failed && plan.moveExpenses.length) {
      const { error } = await admin.from('invoice_expense_items').update({ invoice_id: invoiceId }).in('id', plan.moveExpenses)
      if (error) failed = true
    }

    // Only delete it once it is known to be empty. A count that could not be
    // read is not "nothing left": it used to read as zero, and the duplicate
    // was deleted with whatever was still on it.
    const [left, leftExps] = await Promise.all([
      admin.from('invoice_items').select('id', { count: 'exact', head: true }).eq('invoice_id', sib.id),
      admin.from('invoice_expense_items').select('id', { count: 'exact', head: true }).eq('invoice_id', sib.id),
    ])
    const empty = !failed && !left.error && !leftExps.error && left.count === 0 && leftExps.count === 0
    if (!empty) {
      await recalcInvoiceTotals(admin, sib.id)
      continue
    }
    const { error } = await admin.from('invoices').delete().eq('id', sib.id)
    if (error) await recalcInvoiceTotals(admin, sib.id)
    merged.push(sib.invoice_number)
  }
  // Lines may have moved even when no duplicate was folded in completely.
  if (touched) await recalcInvoiceTotals(admin, invoiceId)
  return merged
}

/**
 * Line items and cashbook allocations for specific invoices, on demand.
 *
 * These two joins are ~80% of the invoices page payload (988 KB of 1375 KB for
 * 270 invoices, measured) and are only ever read for one invoice at a time —
 * the detail panel, the PDF, a statement, or a bulk action that has to walk the
 * covered tasks. The page therefore ships neither, and every reader pulls what
 * it needs through here.
 *
 * Deliberately a SERVER action rather than a browser query. `invoice_items`
 * carries `unit_price`, which `stripInvoiceAmounts` removes for a user without
 * `billing.view_line_pricing`; RLS is `authenticated USING(true)`, so a
 * client-side fetch of the same rows would hand that user the pricing the page
 * took care to withhold. Loading it here keeps the strip on the only path that
 * can enforce it.
 */
export async function getInvoiceDetails(
  invoiceIds: string[],
): Promise<ActionResult<Record<string, unknown>[]>> {
  const guard = await requireReadPermission(PERMS.BILLING_VIEW_INVOICES)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!invoiceIds.length) return { ok: true, data: [] }

  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('invoices')
    .select(`id,
      items:invoice_items(*, task:tasks(id, title, task_date, status, billing_amount_inr, currency, service:services!service_id(id, name)), service:services(id, name)),
      cashbook_invoice_allocations(id, deleted_at, allocated_amount, cashbook_entry:cashbook_entries!cashbook_entry_id(id, reference, entry_date, description, receipt_number, bank_account:bank_accounts(name)))
    `)
    .in('id', invoiceIds)

  if (error) return { ok: false, error: error.message }

  // Same strip the page applies to its own payload — see stripInvoiceList.
  const stripped = stripInvoiceList(
    (data || []) as Record<string, unknown>[],
    { amounts: vis.billingAmounts, linePricing: vis.billingLinePricing },
  )
  return { ok: true, data: stripped }
}

/**
 * One invoice, whole: the same header the page loads plus the detail joins.
 * Behind the panel's "Reload invoice".
 *
 * That used to be a browser query, which failed for every staff login without
 * Cash Book rights ("permission denied for table bank_accounts": the payment
 * rows embed the bank account's name, and that table is closed to staff on
 * purpose). It also handed back the unstripped row, so a user without
 * view_amounts / view_line_pricing got the amounts the page had withheld.
 * Reading here with the service role and the page's own strip fixes both,
 * without opening bank_accounts to anyone.
 */
export async function reloadInvoice(
  invoiceId: string,
): Promise<ActionResult<Record<string, unknown> | null>> {
  const guard = await requireReadPermission(PERMS.BILLING_VIEW_INVOICES)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!invoiceId) return { ok: false, error: 'No invoice chosen' }

  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('invoices')
    .select(`
      *,
      client:clients(id, name, code, phone, email, address, business_partner_id),
      item_count:invoice_items(count),
      payments(id, amount, currency, exchange_rate, amount_inr, payment_date, payment_method, reference, notes),
      expense_items:invoice_expense_items(id, cashbook_entry_id, description, amount, amount_inr, currency, original_amount, original_amount_inr, markup_type, markup_value, markup_amount, notes),
      items:invoice_items(*, task:tasks(id, title, task_date, status, billing_amount_inr, currency, service:services!service_id(id, name)), service:services(id, name)),
      cashbook_invoice_allocations(id, deleted_at, allocated_amount, cashbook_entry:cashbook_entries!cashbook_entry_id(id, reference, entry_date, description, receipt_number, bank_account:bank_accounts(name)))
    `)
    .eq('id', invoiceId)
    .maybeSingle()

  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: true, data: null }

  const [stripped] = stripInvoiceList(
    [data as Record<string, unknown>],
    { amounts: vis.billingAmounts, linePricing: vis.billingLinePricing },
  )
  return { ok: true, data: stripped ?? null }
}

// ── Missed tasks ─────────────────────────────────────────────────────────────
//
// The automatic sync only ever adds a finished task to its own month's DRAFT.
// A task finished late — after that month's invoice went out — or one whose
// month had no draft at all is therefore never billed anywhere, and the only
// remedy used to be deleting the invoice and regenerating it. These two
// actions find such tasks for an invoice's client and add them to it.

/** How far back to look for unbilled work, counted from the invoice's period end. */
const MISSED_LOOKBACK_MONTHS = 12

/**
 * Done, billable tasks for this invoice's client, dated up to the end of its
 * billing period, that are not on any live (non-cancelled) invoice.
 *
 * Tasks a package fee covers have no line of their own by design, so a task
 * tagged to a package is never "missed" — an over-allowance extra gets its own
 * repriced line from the package sync, which this check then sees as billed.
 * The caller also drops tasks the agreement breakdowns list as covered.
 */
export async function findMissedTasks(
  invoiceId: string,
): Promise<ActionResult<MissedTask[]>> {
  const guard = await requireReadPermission(PERMS.BILLING_VIEW_INVOICES)
  if (!guard.ok) return { ok: false, error: guard.error }

  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)
  const admin = createAdminClient()

  const { data: inv } = await admin.from('invoices')
    .select('client_id, billing_period_end, issue_date')
    .eq('id', invoiceId).maybeSingle()
  if (!inv?.client_id) return { ok: false, error: 'Invoice not found' }

  const until = String(inv.billing_period_end || inv.issue_date || new Date().toISOString()).slice(0, 10)
  const since = new Date(`${until}T00:00:00Z`)
  since.setUTCMonth(since.getUTCMonth() - MISSED_LOOKBACK_MONTHS)

  const { data: tasks, error } = await admin.from('tasks')
    .select('id, title, task_date, status, quantity, currency, billing_amount, billing_amount_inr, service:services!service_id(name)')
    .eq('client_id', inv.client_id)
    .is('deleted_at', null)
    .not('is_billable', 'is', false)
    .is('package_id', null)
    .in('status', ['done', 'invoiced'])
    .gte('task_date', since.toISOString().slice(0, 10))
    .lte('task_date', until)
    .order('task_date')
  if (error) return { ok: false, error: error.message }
  if (!tasks?.length) return { ok: true, data: [] }

  const billed = await tasksOnLiveInvoices(admin, tasks.map(t => t.id))
  if (typeof billed === 'string') return { ok: false, error: billed }
  const missed: MissedTask[] = tasks
    .filter(t => !billed.has(t.id))
    .map((t: any) => ({
      id: t.id,
      title: t.title,
      task_date: t.task_date,
      status: t.status,
      quantity: t.quantity,
      currency: t.currency,
      ...(vis.billingLinePricing ? { billing_amount: t.billing_amount ?? t.billing_amount_inr ?? 0 } : {}),
      service_name: t.service?.name ?? null,
    }))
  return { ok: true, data: missed }
}

/**
 * Add finished tasks to an invoice as lines, priced from the task exactly as
 * Generate from tasks does. A draft or reviewed invoice takes them directly; a
 * sent one only with a reason, which goes to its edit history, and its new
 * tasks are marked invoiced like the rest of its lines. A paid or closed
 * invoice is refused — the client has settled it.
 */
export async function addTasksToInvoice(
  invoiceId: string,
  taskIds: string[],
  reason?: string,
): Promise<ActionResult<{ added: number }>> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!taskIds.length) return { ok: false, error: 'No tasks selected' }

  const admin = createAdminClient()
  const gate = await loadEditableInvoice(admin, invoiceId, reason)
  if (!gate.ok) return { ok: false, error: gate.error }
  const { inv, needsReason } = gate

  const added = await insertTaskLines(admin, inv, taskIds)
  if (typeof added === 'string') return { ok: false, error: added }
  if (!added.length) return { ok: false, error: 'Those tasks are already on an invoice.' }

  const notDone: string[] = []
  if (needsReason) {
    const { error: markErr } = await admin.from('tasks').update({ status: 'invoiced' }).in('id', added.map(t => t.id))
    if (markErr) notDone.push(`the tasks were not marked invoiced (${markErr.message})`)
    const { error: logErr } = await admin.from('invoice_change_logs').insert({
      invoice_id: invoiceId, field_name: 'items_added',
      old_value: '', new_value: added.map(t => t.title).join('; '), reason: reason!.trim(),
    })
    if (logErr) notDone.push(`the reason was not saved to the invoice's edit history (${logErr.message})`)
  } else {
    // A draft's package lines collapse covered tasks back into the fee line.
    try { await syncInvoicePackageLines(admin, invoiceId) } catch { /* best-effort */ }
  }

  const totals = await recalcInvoiceTotals(admin, invoiceId)
  revalidatePath('/dashboard/invoices')
  if (typeof totals === 'string') return { ok: false, error: totalNotUpdated('The tasks were added', totals) }
  if (notDone.length) return { ok: false, error: savedBut('The tasks were added', notDone) }
  return { ok: true, data: { added: added.length } }
}

// ── Refresh from tasks ───────────────────────────────────────────────────────
//
// Brings a reviewed or sent invoice back in line with its tasks without
// deleting it: adds the finished tasks it is missing, rewrites lines whose task
// changed, and drops lines whose task was deleted, cancelled or waived. The
// person sees every change first (preview) and picks which to apply.

/**
 * Everything Refresh would change. Loaded when an invoice opens, so the panel
 * can say "2 changes since this was sent" without being asked.
 */
export async function previewInvoiceRefresh(
  invoiceId: string,
): Promise<ActionResult<InvoiceRefreshPreview>> {
  const guard = await requireReadPermission(PERMS.BILLING_VIEW_INVOICES)
  if (!guard.ok) return { ok: false, error: guard.error }

  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)
  const admin = createAdminClient()

  const missed = await findMissedTasks(invoiceId)
  if (!missed.ok) return { ok: false, error: missed.error }

  const diff = await loadRefreshDiff(admin, invoiceId)
  if (typeof diff === 'string') return { ok: false, error: diff }

  const preview: InvoiceRefreshPreview = { add: missed.data || [], update: diff.update, remove: diff.remove }
  return { ok: true, data: vis.billingLinePricing ? preview : stripDiffPrices(preview) }
}

/**
 * Apply the chosen parts of a refresh. The diff is worked out again here and
 * only ids still in it are applied, so a stale screen can't write stale lines.
 */
export async function applyInvoiceRefresh(
  invoiceId: string,
  selection: { add: string[]; update: string[]; remove: string[] },
  reason?: string,
): Promise<ActionResult<{ added: number; updated: number; removed: number }>> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!selection.add.length && !selection.update.length && !selection.remove.length) {
    return { ok: false, error: 'Nothing selected' }
  }

  const admin = createAdminClient()
  const gate = await loadEditableInvoice(admin, invoiceId, reason)
  if (!gate.ok) return { ok: false, error: gate.error }
  const { inv, needsReason } = gate

  const diff = await loadRefreshDiff(admin, invoiceId)
  if (typeof diff === 'string') return { ok: false, error: diff }
  const updates = diff.update.filter(u => selection.update.includes(u.itemId))
  const removals = diff.remove.filter(r => selection.remove.includes(r.itemId))

  // The first line write that fails is remembered and reported at the end;
  // the rest still run and the total is still recalculated, so the invoice is
  // left consistent with whatever did save.
  let lineWriteFailed: string | null = null
  for (const u of updates) {
    const { error } = await admin.from('invoice_items').update({
      description: u.next.description, quantity: u.next.quantity,
      unit_price: u.next.unit_price, total: u.next.total,
    }).eq('id', u.itemId)
    if (error) lineWriteFailed ??= error.message
  }
  if (removals.length) {
    const { error } = await admin.from('invoice_items').delete().in('id', removals.map(r => r.itemId))
    if (error) lineWriteFailed ??= error.message
  }
  const added = selection.add.length ? await insertTaskLines(admin, inv, selection.add) : []
  if (typeof added === 'string') {
    // Lines above may already have changed; do not leave the old total on them.
    if (updates.length || removals.length) await recalcInvoiceTotals(admin, invoiceId)
    revalidatePath('/dashboard/invoices')
    return { ok: false, error: added }
  }

  const notDone: string[] = []
  if (needsReason) {
    if (added.length) {
      const { error: markErr } = await admin.from('tasks').update({ status: 'invoiced' }).in('id', added.map(t => t.id))
      if (markErr) notDone.push(`the added tasks were not marked invoiced (${markErr.message})`)
    }
    const r = reason!.trim()
    const logs = [
      ...(added.length ? [{ field_name: 'items_added', old_value: '', new_value: added.map(t => t.title).join('; ') }] : []),
      ...updates.map(u => ({
        field_name: 'item_refreshed',
        old_value: u.changes.map(c => `${c.field}: ${c.from ?? ''}`).join('; '),
        new_value: u.changes.map(c => `${c.field}: ${c.to ?? ''}`).join('; '),
      })),
      ...removals.map(x => ({ field_name: 'item_removed', old_value: x.description, new_value: `task ${x.why}` })),
    ]
    if (logs.length) {
      const { error: logErr } = await admin.from('invoice_change_logs').insert(logs.map(l => ({ ...l, invoice_id: invoiceId, reason: r })))
      if (logErr) notDone.push(`the reason was not saved to the invoice's edit history (${logErr.message})`)
    }
  } else {
    try { await syncInvoicePackageLines(admin, invoiceId) } catch { /* best-effort */ }
  }

  const totals = await recalcInvoiceTotals(admin, invoiceId)
  revalidatePath('/dashboard/invoices')
  if (lineWriteFailed) {
    return { ok: false, error: `Not every change was saved (${lineWriteFailed}). Reload the page and check this invoice's lines.` }
  }
  if (typeof totals === 'string') return { ok: false, error: totalNotUpdated('The lines were changed', totals) }
  if (notDone.length) return { ok: false, error: savedBut('The lines were changed', notDone) }
  return { ok: true, data: { added: added.length, updated: updates.length, removed: removals.length } }
}

/**
 * Who may change an invoice's lines, and on what terms: draft and reviewed
 * freely, sent ones only with a reason, settled or closed ones not at all.
 */
async function loadEditableInvoice(
  admin: ReturnType<typeof createAdminClient>,
  invoiceId: string,
  reason?: string,
): Promise<{ ok: true; inv: { id: string; client_id: string; status: string }; needsReason: boolean } | { ok: false; error: string }> {
  const { data: inv } = await admin.from('invoices')
    .select('id, client_id, status').eq('id', invoiceId).maybeSingle()
  if (!inv) return { ok: false, error: 'Invoice not found' }
  const open = (ADD_LINES_OPEN as readonly string[]).includes(inv.status)
  const needsReason = (ADD_LINES_WITH_REASON as readonly string[]).includes(inv.status)
  if (!open && !needsReason) {
    return { ok: false, error: `This invoice is ${inv.status}. Change its status first, or put the work on the next draft.` }
  }
  if (needsReason && !reason?.trim()) {
    return { ok: false, error: 'This invoice has been sent — give a reason for changing its lines.' }
  }
  return { ok: true, inv, needsReason }
}

/**
 * Add finished tasks as lines, priced from the task exactly as Generate from
 * tasks does. Re-checks each task on the server — right client, still billable,
 * not under a package, not billed meanwhile — and returns the ones added.
 */
async function insertTaskLines(
  admin: ReturnType<typeof createAdminClient>,
  inv: { id: string; client_id: string },
  taskIds: string[],
): Promise<{ id: string; title: string }[] | string> {
  const { data: tasks, error: tasksErr } = await admin.from('tasks')
    .select('id, title, client_id, status, quantity, currency, billing_amount, billing_amount_inr, is_billable, deleted_at, package_id')
    .in('id', taskIds)
  if (tasksErr) return tasksErr.message
  const billed = await tasksOnLiveInvoices(admin, taskIds)
  if (typeof billed === 'string') return billed
  const eligible = (tasks || []).filter(t =>
    t.client_id === inv.client_id && !t.deleted_at && t.is_billable !== false && !t.package_id
    && ['done', 'invoiced'].includes(t.status) && !billed.has(t.id))
  if (!eligible.length) return []

  const { count } = await admin.from('invoice_items')
    .select('id', { count: 'exact', head: true }).eq('invoice_id', inv.id)
  const offset = count || 0
  const { error } = await admin.from('invoice_items').insert(
    eligible.map((t, idx) => {
      const qty = Number(t.quantity ?? 1) || 1
      const total = taskLineTotal(t)
      return {
        invoice_id: inv.id, task_id: t.id, description: t.title,
        quantity: qty, unit_price: r2(total / qty), total,
        currency: t.currency || 'INR', display_order: offset + idx,
      }
    }),
  )
  if (error) return error.message
  return eligible.map(t => ({ id: t.id, title: t.title }))
}

/** This invoice's task lines compared with their tasks as they are now. */
async function loadRefreshDiff(admin: ReturnType<typeof createAdminClient>, invoiceId: string) {
  const { data: lines, error } = await admin.from('invoice_items')
    .select('id, task_id, package_id, description, quantity, unit_price, total, currency')
    .eq('invoice_id', invoiceId)
  if (error) return error.message
  const taskIds = [...new Set((lines || []).map(l => l.task_id).filter(Boolean))] as string[]
  const tasks = new Map<string, RefreshTask>()
  for (let i = 0; i < taskIds.length; i += 200) {
    const { data, error: tasksErr } = await admin.from('tasks')
      .select('id, title, quantity, billing_amount, billing_amount_inr, currency, status, deleted_at, is_billable, package_id')
      .in('id', taskIds.slice(i, i + 200))
    // Without this a failed read looked like "these tasks were deleted", and
    // Refresh offered to remove their lines.
    if (tasksErr) return tasksErr.message
    for (const t of (data || []) as RefreshTask[]) tasks.set(t.id, t)
  }
  return diffInvoiceAgainstTasks((lines || []) as RefreshLine[], tasks)
}

/**
 * Task ids that already sit on a line of any invoice that is not cancelled.
 * A lookup that fails returns its message instead of a set: an empty answer
 * here means "not billed yet", and the callers would then bill the task again
 * or list it as missed.
 */
async function tasksOnLiveInvoices(admin: ReturnType<typeof createAdminClient>, taskIds: string[]): Promise<Set<string> | string> {
  const billed = new Set<string>()
  // Chunked: a year of tasks for a busy client overflows a single IN list.
  for (let i = 0; i < taskIds.length; i += 200) {
    const { data, error } = await admin.from('invoice_items')
      .select('task_id, invoice:invoices!inner(status)')
      .in('task_id', taskIds.slice(i, i + 200))
    if (error) return error.message
    for (const row of (data || []) as any[]) {
      if (row.task_id && row.invoice?.status !== 'cancelled') billed.add(row.task_id)
    }
  }
  return billed
}

/**
 * Recompute subtotal, tax and total from the lines actually on the invoice,
 * and move a sent invoice between partial and paid when its total changed.
 * The ONE place an invoice's totals are written from the Invoices screen.
 */
async function recalcInvoiceTotals(
  admin: ReturnType<typeof createAdminClient>,
  invoiceId: string,
): Promise<(InvoiceTotals & { status: string }) | string> {
  const [{ data: items, error: itemsErr }, { data: exps, error: expsErr }, { data: inv, error }] = await Promise.all([
    admin.from('invoice_items').select('total').eq('invoice_id', invoiceId),
    admin.from('invoice_expense_items').select('amount').eq('invoice_id', invoiceId),
    admin.from('invoices').select('status, paid_amount, tax_rate, tax_amount, discount_amount, previous_balance').eq('id', invoiceId).single(),
  ])
  if (error || !inv) return error?.message ?? 'Invoice not found'
  // Lines or expenses that could not be read are not "no lines": totalling
  // them as empty wrote a total of 0 (or one without its expenses) over the
  // real one. Leave the stored total alone and say why.
  if (itemsErr) return itemsErr.message
  if (expsErr) return expsErr.message
  const totals = computeInvoiceTotals({
    lineTotals:      (items || []).map(r => r.total),
    expenseAmounts:  (exps || []).map(r => r.amount),
    taxRate:         inv.tax_rate,
    taxAmount:       inv.tax_amount,
    discount:        inv.discount_amount,
    previousBalance: inv.previous_balance,
  })
  const status = deriveInvoiceStatus(inv.status, totals.total_amount, Number(inv.paid_amount || 0))
  const { error: upErr } = await admin.from('invoices').update({
    ...totals, status, updated_at: new Date().toISOString(),
  }).eq('id', invoiceId)
  if (upErr) return upErr.message
  return { ...totals, status }
}

type TotalsResult = ActionResult<InvoiceTotals & { status: string }>

/** The lines saved but the re-total did not: say both, and what to do. */
function totalNotUpdated(whatSaved: string, why: string): string {
  return `${whatSaved}, but the invoice total could not be updated (${why}). Reload the page and check the total before sending this invoice.`
}

/** The lines saved but a follow-up write did not: say both, so nobody repeats the part that worked. */
function savedBut(whatSaved: string, notDone: string[]): string {
  return `${whatSaved}, but ${notDone.join(' and ')}. Do not repeat the change; reload the page and check this invoice.`
}

/** Lines may change on draft/reviewed freely; on a sent invoice only under Force edit. */
async function loadLineEditable(admin: ReturnType<typeof createAdminClient>, invoiceId: string, force: boolean) {
  const { data: inv } = await admin.from('invoices').select('id, status, currency').eq('id', invoiceId).maybeSingle()
  if (!inv) return { ok: false as const, error: 'Invoice not found' }
  if (['cancelled', 'bad_debt'].includes(inv.status)) return { ok: false as const, error: `This invoice is ${inv.status}.` }
  if (!['draft', 'reviewed'].includes(inv.status) && !force) {
    return { ok: false as const, error: 'This invoice has been sent — unlock it with Force edit first.' }
  }
  return { ok: true as const, inv }
}

/**
 * Change the tax rate, discount or previous balance (any subset) and re-total.
 * With no change given it just re-totals from the stored lines.
 *
 * A change follows the same rule as a line: free on a draft or reviewed
 * invoice, only under Force edit once it has been sent, never on a cancelled
 * or written-off one. This action used to skip that rule, so a discount could
 * be taken off a paid invoice (total up, status back to partial) with no
 * reason on record. A bare re-total is not a change and is always allowed.
 */
export async function saveInvoiceTotals(
  invoiceId: string,
  patch: { tax_rate?: number; discount_amount?: number; previous_balance?: number } = {},
  force = false,
): Promise<TotalsResult> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  if (patch.tax_rate !== undefined || patch.discount_amount !== undefined || patch.previous_balance !== undefined) {
    const chk = await loadLineEditable(admin, invoiceId, force)
    if (!chk.ok) return { ok: false, error: chk.error }
  }
  const update: Record<string, number> = {}
  if (patch.tax_rate !== undefined) {
    if (!(patch.tax_rate >= 0)) return { ok: false, error: 'Invalid tax rate' }
    update.tax_rate = patch.tax_rate
    if (patch.tax_rate === 0) update.tax_amount = 0
  }
  if (patch.discount_amount !== undefined) {
    if (!(patch.discount_amount >= 0)) return { ok: false, error: 'Invalid discount' }
    update.discount_amount = r2(patch.discount_amount)
  }
  if (patch.previous_balance !== undefined) {
    if (!(patch.previous_balance >= 0)) return { ok: false, error: 'Invalid previous balance' }
    update.previous_balance = r2(patch.previous_balance)
  }
  if (Object.keys(update).length) {
    const { error } = await admin.from('invoices').update(update).eq('id', invoiceId)
    if (error) return { ok: false, error: error.message }
  }
  const res = await recalcInvoiceTotals(admin, invoiceId)
  if (typeof res === 'string') {
    return { ok: false, error: Object.keys(update).length ? totalNotUpdated('The change was saved', res) : res }
  }
  revalidatePath('/dashboard/invoices')
  return { ok: true, data: res }
}

/**
 * Remove one entry from the discount log (the list under Financial analytics).
 *
 * The invoice keeps the discount its newest REMAINING entry records, so taking
 * out a stale duplicate changes nothing on the invoice, and taking out the
 * only entry removes the discount. Order matters: the invoice is changed
 * first (a draft or reviewed one only; a sent invoice is corrected on the
 * invoice, under Force edit), and the entry goes only after that worked.
 *
 * The screen used to do this in the browser, the other way round and with
 * nothing checked: one click took the discount off a paid invoice, a refused
 * change left a discount on the invoice with no entry behind it, and a failed
 * read of the remaining entries was taken for "none left" and wiped the
 * discount.
 */
export async function removeInvoiceDiscountLog(
  logId: string,
): Promise<ActionResult<{ invoiceId: string; discount: number; totals: (InvoiceTotals & { status: string }) | null }>> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()

  const { data: log, error: logErr } = await admin.from('discount_logs')
    .select('id, invoice_id').eq('id', logId).maybeSingle()
  if (logErr) return { ok: false, error: logErr.message }
  if (!log) return { ok: false, error: 'This discount entry is no longer there. Reload the page.' }
  const invoiceId = log.invoice_id as string | null

  let discount = 0
  let totals: (InvoiceTotals & { status: string }) | null = null
  if (invoiceId) {
    const [{ data: rest, error: restErr }, { data: inv, error: invErr }] = await Promise.all([
      admin.from('discount_logs').select('id, discount_amount')
        .eq('invoice_id', invoiceId).neq('id', logId).order('created_at', { ascending: false }).limit(1),
      admin.from('invoices').select('id, status, discount_amount').eq('id', invoiceId).maybeSingle(),
    ])
    if (restErr) return { ok: false, error: restErr.message }
    if (invErr) return { ok: false, error: invErr.message }
    discount = r2(Number(rest?.[0]?.discount_amount) || 0)
    // An entry whose invoice is gone is only a leftover line in the list.
    if (inv && Math.abs(discount - Number(inv.discount_amount || 0)) > 0.005) {
      // Removing this entry changes what the invoice asks for. That is free on
      // a draft or reviewed invoice only; a sent one is corrected on the
      // invoice itself, under Force edit, so the reason is on record.
      if (['cancelled', 'bad_debt'].includes(inv.status)) {
        return { ok: false, error: `This invoice is ${inv.status === 'bad_debt' ? 'written off' : 'cancelled'}. Its discount entry stays on record.` }
      }
      if (!['draft', 'reviewed'].includes(inv.status)) {
        return { ok: false, error: 'This invoice has been sent, so its discount is not changed from this list. Open the invoice, unlock it with Force edit and correct the discount there.' }
      }
      const { error: upErr } = await admin.from('invoices').update({ discount_amount: discount }).eq('id', invoiceId)
      if (upErr) return { ok: false, error: upErr.message }
      const res = await recalcInvoiceTotals(admin, invoiceId)
      if (typeof res === 'string') return { ok: false, error: totalNotUpdated("The invoice's discount was changed", res) }
      totals = res
    }
  }

  const { data: gone, error: delErr } = await admin.from('discount_logs').delete().eq('id', logId).select('id')
  if (delErr || !gone?.length) {
    const why = delErr?.message ?? 'no entry was removed'
    return {
      ok: false,
      error: totals
        ? savedBut("The invoice's discount was changed", [`its entry in the discount list could not be removed (${why})`])
        : `Could not remove the entry (${why})`,
    }
  }
  revalidatePath('/dashboard/invoices')
  return { ok: true, data: { invoiceId: invoiceId ?? '', discount, totals } }
}

/** Remove one line; a task line frees its task back to 'done'. */
export async function removeInvoiceLine(invoiceId: string, itemId: string, force = false): Promise<TotalsResult> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const chk = await loadLineEditable(admin, invoiceId, force)
  if (!chk.ok) return { ok: false, error: chk.error }
  const { data: item, error } = await admin.from('invoice_items')
    .delete().eq('id', itemId).eq('invoice_id', invoiceId).select('task_id').maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (item?.task_id) await admin.from('tasks').update({ status: 'done' }).eq('id', item.task_id)
  const res = await recalcInvoiceTotals(admin, invoiceId)
  if (typeof res === 'string') return { ok: false, error: totalNotUpdated('The line was removed', res) }
  revalidatePath('/dashboard/invoices')
  return { ok: true, data: res }
}

/** Set one line's unit price (total = price × quantity) and re-total. */
export async function setInvoiceLinePrice(invoiceId: string, itemId: string, unitPrice: number, force = false): Promise<TotalsResult> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!(unitPrice >= 0)) return { ok: false, error: 'Invalid price' }
  const admin = createAdminClient()
  const chk = await loadLineEditable(admin, invoiceId, force)
  if (!chk.ok) return { ok: false, error: chk.error }
  const { data: item } = await admin.from('invoice_items').select('quantity').eq('id', itemId).eq('invoice_id', invoiceId).maybeSingle()
  if (!item) return { ok: false, error: 'Line not found' }
  const { error } = await admin.from('invoice_items')
    .update({ unit_price: unitPrice, total: r2(unitPrice * (Number(item.quantity) || 1)) }).eq('id', itemId)
  if (error) return { ok: false, error: error.message }
  const res = await recalcInvoiceTotals(admin, invoiceId)
  if (typeof res === 'string') return { ok: false, error: totalNotUpdated('The price was saved', res) }
  revalidatePath('/dashboard/invoices')
  return { ok: true, data: res }
}

/** Add a manual one-off line (quantity 1) and re-total. */
export async function addManualInvoiceLine(
  invoiceId: string, description: string, unitPrice: number, force = false,
): Promise<ActionResult<{ item: Record<string, unknown>; totals: InvoiceTotals & { status: string } }>> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!description.trim() || !(unitPrice > 0)) return { ok: false, error: 'Enter a description and a price' }
  const admin = createAdminClient()
  const chk = await loadLineEditable(admin, invoiceId, force)
  if (!chk.ok) return { ok: false, error: chk.error }
  const { count } = await admin.from('invoice_items').select('id', { count: 'exact', head: true }).eq('invoice_id', invoiceId)
  const price = r2(unitPrice)
  const { data: item, error } = await admin.from('invoice_items').insert({
    invoice_id: invoiceId, description: description.trim(), quantity: 1, unit_price: price,
    total: price, currency: chk.inv.currency || 'INR', display_order: count || 0,
  }).select().single()
  if (error || !item) return { ok: false, error: error?.message ?? 'Could not add the line' }
  const res = await recalcInvoiceTotals(admin, invoiceId)
  // The line is saved at this point: say so, or the user adds it a second time.
  if (typeof res === 'string') return { ok: false, error: totalNotUpdated('The line was added', res) }
  revalidatePath('/dashboard/invoices')
  return { ok: true, data: { item, totals: res } }
}

/**
 * Change the status of one or more invoices, checking each against the shared
 * rules (lib/invoices/status-change). Invoices that may not move are skipped
 * and reported, never written. Side effects match the old screen code:
 * Sent fills a missing due date (net-30 from issue date) and marks the tasks
 * invoiced; Draft / Cancelled free the tasks back to done.
 */
export async function setInvoicesStatus(
  invoiceIds: string[],
  newStatus: string,
): Promise<ActionResult<{ updated: { id: string; status: string; due_date: string | null }[]; skipped: { id: string; invoice_number: string; reason: string }[] }>> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!invoiceIds.length) return { ok: true, data: { updated: [], skipped: [] } }
  const admin = createAdminClient()
  const { data: rows, error } = await admin.from('invoices')
    .select('id, invoice_number, status, issue_date, due_date, total_amount, paid_amount, cashbook_invoice_allocations(deleted_at), items:invoice_items(task_id)')
    .in('id', invoiceIds)
  if (error) return { ok: false, error: error.message }

  const updated: { id: string; status: string; due_date: string | null }[] = []
  const skipped: { id: string; invoice_number: string; reason: string }[] = []
  const now = new Date().toISOString()
  for (const inv of (rows || []) as any[]) {
    const reason = statusChangeBlocked({
      status: inv.status, total_amount: inv.total_amount, paid_amount: inv.paid_amount,
      hasAllocations: (inv.cashbook_invoice_allocations || []).some((a: { deleted_at: string | null }) => !a.deleted_at),
    }, newStatus)
    if (reason) { skipped.push({ id: inv.id, invoice_number: inv.invoice_number, reason }); continue }

    const due_date: string | null = newStatus === 'sent' && !inv.due_date
      ? addDaysISO(inv.issue_date || todayISO(), 30)
      : inv.due_date
    // Conditional on the status read above, so a concurrent change is not overwritten.
    const { data: done, error: upErr } = await admin.from('invoices')
      .update({ status: newStatus, due_date, updated_at: now })
      .eq('id', inv.id).eq('status', inv.status).select('id')
    if (upErr || !done?.length) {
      skipped.push({ id: inv.id, invoice_number: inv.invoice_number, reason: upErr?.message ?? 'changed meanwhile' })
      continue
    }
    const taskIds = ((inv.items || []) as { task_id: string | null }[]).map(i => i.task_id).filter(Boolean) as string[]
    const taskStatus = newStatus === 'sent' ? 'invoiced' : (newStatus === 'draft' || newStatus === 'cancelled') ? 'done' : null
    if (taskStatus && taskIds.length) await admin.from('tasks').update({ status: taskStatus }).in('id', taskIds)
    updated.push({ id: inv.id, status: newStatus, due_date })
  }
  revalidatePath('/dashboard/invoices')
  return { ok: true, data: { updated, skipped } }
}

/**
 * Delete an invoice. Only a draft or reviewed invoice with no money on it —
 * anything the client has been sent is cancelled instead, so its number is
 * never reused for a different document.
 */
export async function deleteInvoiceAction(invoiceId: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { data: inv, error: readErr } = await admin.from('invoices')
    .select('id, status, paid_amount, cashbook_invoice_allocations(deleted_at), items:invoice_items(task_id)')
    .eq('id', invoiceId).maybeSingle()
  if (readErr) return { ok: false, error: readErr.message }
  if (!inv) return { ok: false, error: 'Invoice not found' }
  if (!['draft', 'reviewed'].includes(inv.status)) {
    return { ok: false, error: `This invoice is ${inv.status}. Cancel it instead of deleting it.` }
  }
  const live = ((inv as any).cashbook_invoice_allocations || []).some((a: { deleted_at: string | null }) => !a.deleted_at)
  if (Number(inv.paid_amount || 0) > 0.005 || live) {
    return { ok: false, error: 'Invoice has payments. Reverse them in the Cash Book first.' }
  }
  const taskIds = (((inv as any).items || []) as { task_id: string | null }[]).map(i => i.task_id).filter(Boolean) as string[]
  // Release the tasks first, and stop when that fails. An invoice deleted
  // while its tasks still say "invoiced" leaves work that Generate from tasks
  // and the unbilled list never offer again.
  if (taskIds.length) {
    const { error: releaseErr } = await admin.from('tasks').update({ status: 'done' }).in('id', taskIds).neq('status', 'done')
    if (releaseErr) return { ok: false, error: `Nothing was deleted: this invoice's tasks could not be released (${releaseErr.message}).` }
  }
  // Only reversed links can be left here (a live one was refused above). If
  // they cannot be removed, stop before the lines go: the invoice would be
  // left standing with no lines.
  const { error: allocErr } = await admin.from('cashbook_invoice_allocations').delete().eq('invoice_id', invoiceId)
  if (allocErr) return { ok: false, error: `Nothing was deleted: this invoice's reversed Cash Book links could not be removed (${allocErr.message}).` }
  const { error: itemsErr } = await admin.from('invoice_items').delete().eq('invoice_id', invoiceId)
  if (itemsErr) return { ok: false, error: itemsErr.message }
  const { error } = await admin.from('invoices').delete().eq('id', invoiceId)
  if (error) return { ok: false, error: error.message }
  revalidatePath('/dashboard/invoices')
  return { ok: true }
}

// ── Duplicate-billing guards for the browser-side generators ─────────────────
//
// "Generate from tasks" and "Generate in bulk" run in the browser and write
// their lines with the user's own RLS client. Both work out which tasks are
// already billed when they FETCH the list and neither asks again when it
// WRITES, and that client can only see invoices the user is allowed to read —
// so a conflict on an invoice outside their visibility came back clean. Those
// two gaps are how INV-2611-061A came to repeat two lines that were already on
// INV-2611-061-2 and -3. The actions below hand those screens the same
// service-role answers the Refresh path enforces, to ask with immediately
// before they insert their lines.

/**
 * Which of these tasks already sit on a line of a live (non-cancelled)
 * invoice, and where. A task absent from the result is billed nowhere.
 */
export async function tasksAlreadyBilled(
  taskIds: string[],
): Promise<ActionResult<BilledTaskMap>> {
  const guard = await requireReadPermission(PERMS.BILLING_VIEW_INVOICES)
  if (!guard.ok) return { ok: false, error: guard.error }

  const ids = [...new Set(taskIds.filter(Boolean))]
  if (!ids.length) return { ok: true, data: {} }

  const admin = createAdminClient()
  const out: BilledTaskMap = {}
  // Chunked: PostgREST caps an IN list, and a year of a busy client's tasks
  // overflows one — the same 200 the Refresh path uses.
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin.from('invoice_items')
      .select('task_id, invoice:invoices!inner(id, invoice_number, status)')
      .in('task_id', ids.slice(i, i + 200))
    if (error) return { ok: false, error: error.message }
    for (const row of (data || []) as any[]) {
      const inv = row.invoice
      if (!row.task_id || !inv || inv.status === 'cancelled') continue
      const list = (out[row.task_id] ||= [])
      // Two lines for one task on one invoice is itself the bug being fixed —
      // name the invoice once.
      if (!list.some(b => b.invoice_id === inv.id)) {
        list.push({ invoice_id: inv.id, invoice_number: inv.invoice_number, status: inv.status })
      }
    }
  }
  return { ok: true, data: out }
}

/**
 * The live invoice already covering each client+month asked about, keyed
 * `${client_id}__${month}`.
 *
 * Both generators only ever looked for an existing DRAFT for the month, so a
 * month whose invoice had already gone out got a SECOND invoice instead of the
 * late work being added to the one the client is holding. For a client who
 * pays whenever they like that is the ordinary case, not the rare one. With
 * this the caller can add to the invoice that exists and leave the numbering
 * alone.
 */
export async function invoicesCoveringMonths(
  wanted: { client_id: string; month: string }[],
): Promise<ActionResult<CoveringInvoiceMap>> {
  const guard = await requireReadPermission(PERMS.BILLING_VIEW_INVOICES)
  if (!guard.ok) return { ok: false, error: guard.error }

  const clientIds = [...new Set(wanted.map(w => w.client_id).filter(Boolean))]
  const months = [...new Set(wanted.map(w => w.month).filter(Boolean))]
  if (!clientIds.length || !months.length) return { ok: true, data: {} }

  // Match on billing_period_start: the one convention the task-done trigger,
  // Generate and Batch Generate all write, so matching on it is matching on
  // "the invoice for this month".
  const admin = createAdminClient()
  const { data, error } = await admin.from('invoices')
    .select('id, client_id, invoice_number, status, currency, billing_period_start')
    .in('client_id', clientIds)
    .in('billing_period_start', months.map(monthStart))
    .neq('status', 'cancelled')
  if (error) return { ok: false, error: error.message }

  return { ok: true, data: pickCovering((data || []) as CoveringRow[], months) }
}

// ── Service column on the printed invoice ────────────────────────────────────
//
// Who may reshape a client-facing document is the same question as who may
// move an invoice through its workflow — the people who send them. Gated on
// the pair rather than billing.edit alone for the reason recorded in
// RECORD_PAYMENT_PERMS: a collections role that sends invoices is exactly who
// needs this, and refusing them would repeat the split that made "Permission
// denied." appear on one screen for something allowed on another.
const INVOICE_PRESENTATION_PERMS = [PERMS.BILLING_EDIT, PERMS.BILLING_VIEW_WORKFLOW] as const

/**
 * Set (or clear) the Service column override for ONE invoice.
 * `null` means "follow the client's default" — see lib/invoices/service-column.
 */
export async function setInvoiceServiceColumn(
  invoiceId: string,
  value: boolean | null,
): Promise<ActionResult<null>> {
  const guard = await requireAnyPermission(INVOICE_PRESENTATION_PERMS)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!invoiceId) return { ok: false, error: 'Missing invoice.' }

  try {
    const admin = createAdminClient()
    const { error } = await admin
      .from('invoices')
      .update({ show_service_column: value, updated_at: new Date().toISOString() })
      .eq('id', invoiceId)
    if (error) return { ok: false, error: missingColumn(error.message) }
    revalidatePath('/dashboard/invoices')
    return { ok: true, data: null }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? missingColumn(err.message) : 'Could not save.' }
  }
}

/** Set the client's standing rule, and clear this invoice's override so it follows. */
export async function setClientServiceColumnDefault(
  clientId: string,
  value: boolean,
  alsoClearInvoiceId?: string,
): Promise<ActionResult<null>> {
  const guard = await requireAnyPermission(INVOICE_PRESENTATION_PERMS)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!clientId) return { ok: false, error: 'Missing client.' }

  try {
    const admin = createAdminClient()
    const { error } = await admin
      .from('clients')
      .update({ invoice_show_services: value })
      .eq('id', clientId)
    if (error) return { ok: false, error: missingColumn(error.message) }
    let clearErr: string | null = null
    if (alsoClearInvoiceId) {
      const { error: invErr } = await admin.from('invoices').update({ show_service_column: null }).eq('id', alsoClearInvoiceId)
      if (invErr) clearErr = invErr.message
    }
    revalidatePath('/dashboard/invoices')
    if (clearErr) {
      return { ok: false, error: `The client's rule was saved, but this invoice still has its own setting (${missingColumn(clearErr)}). Change it on the invoice.` }
    }
    return { ok: true, data: null }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? missingColumn(err.message) : 'Could not save.' }
  }
}

/**
 * Turn "that column isn't there" into something a person can act on.
 *
 * Two different wordings reach here and both had to be matched by hand:
 * Postgres says `column "x" does not exist`, while PostgREST answers a write
 * against an unknown column with PGRST204 — "Could not find the 'x' column of
 * 'invoices' in the schema cache". Only the second one actually shows up on
 * this path, which is exactly what the first version of this function missed.
 */
function missingColumn(message: string): string {
  const unknownColumn =
    /column .* does not exist/i.test(message) ||
    /could not find the .* column/i.test(message) ||
    /schema cache/i.test(message)
  return unknownColumn
    ? 'The Service column needs migration 20260902100000 applied first — see supabase/APPLIED.md.'
    : message
}
