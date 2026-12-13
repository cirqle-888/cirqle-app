import { createTypedAdminClient, createAdminClient } from '@/lib/supabase/server'
import { recalcTaskEarnings } from '@/lib/contributions/recalc'
import { getInvoiceDateForTaskMonth, toSequenceMonth } from '@/lib/invoices/numbering'

// Canonical money rounding — a local Math.round(n * 100) / 100 disagrees at
// the .xx5 midpoints (1.005 -> 1.00 instead of 1.01). See currency.ts round2.
import { round2 as r2 } from '@/lib/calculations/currency'
import { syncInvoicePackageLines } from '@/lib/packages/sync-invoice'
import { isBillableTask } from '@/lib/tasks/billable'
import { computeMarkup, cushionForLine } from '@/lib/finance/markup'

/**
 * Recalculate one task's stored earnings after its billing, service, date,
 * tools or contributions changed. A thin wrapper over recalcTaskEarnings
 * (lib/contributions/recalc.ts), the single earnings writer: it leaves paid or
 * locked months alone, skips deleted tasks, clears scores of tasks cancelled
 * without honouring contributions, and removes rows of people no longer on it.
 */
export async function recalcTaskCommissions(taskId: string, userId?: string) {
  const res = await recalcTaskEarnings(createAdminClient(), [taskId], { userId })
  if (!res.ok) {
    console.error('Task recalc failed:', res.error)
    return { error: res.error }
  }
  return { success: true, updatedCount: res.updated + res.deleted }
}

/**
 * Automatically syncs draft invoice items with updated task details.
 * If a task's billing_amount_inr changes, we update the `unit_price` and `total` of linked invoice items,
 * and recalculate the total of the parent draft invoice.
 */
export async function syncDraftInvoices(taskId: string) {
  const supabase = createTypedAdminClient()

  const { data: task } = await supabase.from('tasks')
    .select('id, title, status, client_id, task_date, billing_amount_inr, currency, billing_amount, quantity, deleted_at, is_billable')
    .eq('id', taskId).single()
  
  if (!task) return { error: 'Task not found' }

  // 1. Find all existing invoice items linked to this task
  const { data: items } = await supabase.from('invoice_items').select('id, invoice_id, quantity').eq('task_id', taskId)
  // `tasks.billing_amount` is the LINE TOTAL (rate × qty) — tasks carry no
  // unit_price column, so the invoice line's rate is derived by dividing back
  // out. Getting this wrong is what made every PDF read "Qty 1 × <total>".
  const taskAmt = task.billing_amount || 0
  const taskQty = Number(task.quantity ?? 1) || 1
  const taskUnitPrice = Math.round((taskAmt / taskQty) * 100) / 100
  const invoiceIdsToRecalculate = new Set<string>()

    if (task.deleted_at || task.status === 'cancelled' || !isBillableTask(task)) {
      // Deleted, cancelled or WAIVED → strip any draft line this task carries,
      // and never add one. A waived task keeps its amount (that is what pays the
      // designer); what it loses is the client's invoice line.
      if (items && items.length > 0) {
        const invoiceIds = Array.from(new Set(items.map(i => i.invoice_id).filter((id): id is string => id !== null)))
        const { data: invoices } = await supabase.from('invoices').select('id').in('id', invoiceIds).eq('status', 'draft')
        const draftInvoiceIds = new Set((invoices || []).map(inv => inv.id))
        for (const item of items) {
          if (item.invoice_id && draftInvoiceIds.has(item.invoice_id)) {
            await supabase.from('invoice_items').delete().eq('id', item.id!)
            invoiceIdsToRecalculate.add(item.invoice_id)
          }
        }
      }
    } else if (items && items.length > 0) {
      // Extract unique invoice IDs
      const invoiceIds = Array.from(new Set(items.map(i => i.invoice_id).filter((id): id is string => id !== null)))
  
      // Find which of these invoices are in 'draft' status
      const { data: invoices } = await supabase.from('invoices').select('id, status').in('id', invoiceIds).eq('status', 'draft')
      if (invoices && invoices.length > 0) {
        const draftInvoiceIds = new Set(invoices.map(inv => inv.id))
        const draftItemsToUpdate = items.filter(i => draftInvoiceIds.has(i.invoice_id!))
      
      for (const item of draftItemsToUpdate) {
        // Update the invoice item with latest task details. quantity/unit_price
        // both come from the task so a qty change on the task is reflected.
        await supabase.from('invoice_items').update({
          description: task.title,
          quantity: taskQty,
          unit_price: taskUnitPrice,
          total: taskAmt,
        }).eq('id', item.id!)
        
        invoiceIdsToRecalculate.add(item.invoice_id!)
      }
    }
  } else if (task.status === 'done' && task.client_id && task.task_date) {
    // 2. Task is done but not on any invoice. Try to add it to an existing draft invoice for this month.
    const fromDateObj = new Date(task.task_date)
    const taskMonth = `${fromDateObj.getFullYear()}-${String(fromDateObj.getMonth() + 1).padStart(2, '0')}`
    const invoiceDate = getInvoiceDateForTaskMonth(taskMonth)
    const sequenceMonth = toSequenceMonth(invoiceDate)

    const { data: draftInvoice } = await supabase
      .from('invoices')
      .select('id')
      .eq('client_id', task.client_id)
      .eq('status', 'draft')
      .like('invoice_number', `INV-${sequenceMonth}-%`)
      // Oldest first: the base number (INV-2612-061), not a stray "-2" duplicate.
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (draftInvoice) {
      // Determine the next display order
      const { data: existingItemsInInv } = await supabase.from('invoice_items').select('display_order').eq('invoice_id', draftInvoice.id)
      const nextOrder = existingItemsInInv?.length ? Math.max(...existingItemsInInv.map(i => i.display_order || 0)) + 1 : 0
      
      const { error } = await supabase.from('invoice_items').insert({
        invoice_id: draftInvoice.id,
        task_id: task.id,
        description: task.title,
        quantity: taskQty,
        unit_price: taskUnitPrice,
        total: taskAmt,
        currency: task.currency || 'INR',
        display_order: nextOrder
      })
      
      if (!error) {
        invoiceIdsToRecalculate.add(draftInvoice.id)
      }
    }
  }

  // 3. Reconcile package lines on every invoice this task touched.
  //
  // Runs BEFORE the recalculation below, and AFTER the per-task sync above —
  // that order is the whole point. The task sync re-adds a line for every done
  // task, including ones a package fee already covers; this collapses those
  // back into the fee line, and adds the fee itself when the month is due one.
  // Doing it here rather than only in the manual Resync is what makes a monthly
  // retainer appear on its own.
  //
  // Best-effort: a package problem must never fail a task save. Each invoice is
  // guarded separately so one bad package can't stop the others.
  for (const invId of invoiceIdsToRecalculate) {
    try {
      await syncInvoicePackageLines(supabase as any, invId)
    } catch { /* leave this invoice's package lines to the manual Resync */ }
  }

  // 4. Recalculate totals for all affected draft invoices
  for (const invId of invoiceIdsToRecalculate) {
    const { data: allItems } = await supabase.from('invoice_items').select('total').eq('invoice_id', invId)
    const { data: allExps } = await supabase.from('invoice_expense_items').select('amount').eq('invoice_id', invId)
    const { data: inv } = await supabase.from('invoices').select('discount_amount, tax_amount, previous_balance').eq('id', invId).single()
    
    const taskTotal = (allItems || []).reduce((sum, it) => sum + (it.total || 0), 0)
    const expTotal = (allExps || []).reduce((sum, e) => sum + (e.amount || 0), 0)
    const discount = inv?.discount_amount || 0
    const tax = inv?.tax_amount || 0
    const prevBal = inv?.previous_balance || 0
    
    const subtotal = r2(taskTotal + expTotal)
    const total_amount = r2(subtotal - discount + tax + prevBal)
    
    await supabase.from('invoices').update({
      subtotal,
      total_amount
    }).eq('id', invId)
  }

  return { success: true, updatedInvoices: invoiceIdsToRecalculate.size }
}

/**
 * Keep the entry's line on its client's draft invoice in step with the entry.
 * `cushionEdited` says the rebill cushion itself was changed on this save, so
 * it replaces whatever cushion the line carries (see cushionForLine).
 */
/**
 * `opts.released`: the entry's money came back (it has a live reversal), so
 * it is treated like a deleted entry — taken off a DRAFT invoice it was
 * rebilled on. A non-draft invoice is never touched here.
 */
export async function syncDraftInvoiceExpenses(entryId: string, opts: { cushionEdited?: boolean; released?: boolean } = {}) {
  const supabase = createTypedAdminClient()

  // 1. Get the entry
  // markup_type/markup_value may not exist yet (migration 20260904150000).
  // A failed select would take the whole sync down, so they are fetched in a
  // second, optional query rather than widening the one the sync depends on.
  const { data: entry } = await supabase.from('cashbook_entries')
    .select('id, type, amount, amount_inr, currency, description, client_id, entry_date, deleted_at')
    .eq('id', entryId).single()

  const { data: markupRow } = await supabase.from('cashbook_entries')
    .select('markup_type, markup_value')
    .eq('id', entryId).maybeSingle()
  const entryMarkupType  = (markupRow as { markup_type?: string } | null)?.markup_type ?? 'none'
  const entryMarkupValue = Number((markupRow as { markup_value?: number } | null)?.markup_value ?? 0)

  // An ad top-up (wallet funding, migration 20261027120000) is never rebilled:
  // the client is billed the actual ad spend instead. Optional column — on a
  // pre-migration DB this read fails and the entry is treated as before.
  const { data: adRow } = await createAdminClient().from('cashbook_entries')
    .select('ad_account_id').eq('id', entryId).maybeSingle()
  const isAdTopUp = !!(adRow as { ad_account_id?: string | null } | null)?.ad_account_id

  const invoiceIdsToRecalculate = new Set<string>()

  // 2. Check if this entry is already an expense item
  const { data: existingExp } = await supabase.from('invoice_expense_items')
    .select('id, invoice_id, amount, amount_inr, currency, original_amount, original_amount_inr, markup_type, markup_value')
    .eq('cashbook_entry_id', entryId)
    .maybeSingle()

  if (!entry || entry.deleted_at || opts.released || isAdTopUp || entry.type !== 'outflow' || !entry.client_id || !entry.entry_date) {
    if (existingExp) {
      const { data: inv } = await supabase.from('invoices').select('status').eq('id', existingExp.invoice_id).single()
      if (inv && inv.status === 'draft') {
        await supabase.from('invoice_expense_items').delete().eq('id', existingExp.id)
        invoiceIdsToRecalculate.add(existingExp.invoice_id)
      }
    }
  } else if (existingExp) {
    const { data: inv } = await supabase.from('invoices').select('status, currency, exchange_rate').eq('id', existingExp.invoice_id).single()
    if (inv && inv.status === 'draft') {
      let billing = entry.amount
      if (entry.currency !== inv.currency) billing = r2(entry.amount_inr / (inv.exchange_rate || 1))

      // The cushion is always re-applied to the CURRENT cost, so a corrected
      // cost carries its cushion with it instead of leaving a stale total.
      const c = cushionForLine(
        { type: existingExp.markup_type, value: existingExp.markup_value },
        { type: entryMarkupType, value: entryMarkupValue },
        opts.cushionEdited ?? false,
      )
      // A flat cushion is an amount in its own currency — the entry's, or the
      // invoice's for one set on the line — converted alongside the cost.
      const base = c.source === 'entry' ? entry.amount : billing
      const flatIn = (to: number) => c.type === 'fixed' && base !== 0 ? r2(c.value * (to / base)) : c.value
      const valueInInvoiceCcy = flatIn(billing)
      const marked    = computeMarkup(billing,          c.type, valueInInvoiceCcy)
      const markedInr = computeMarkup(entry.amount_inr, c.type, flatIn(entry.amount_inr))

      await supabase.from('invoice_expense_items').update({
        original_amount: entry.amount,
        original_amount_inr: entry.amount_inr,
        amount: marked.billed,
        amount_inr: markedInr.billed,
        markup_type: c.type,
        markup_value: valueInInvoiceCcy,
        markup_amount: marked.markupAmount,
        description: entry.description || ''
      }).eq('id', existingExp.id)

      invoiceIdsToRecalculate.add(existingExp.invoice_id)
    }
  } else {
    // 3. Try to add to a draft invoice for this month
    const fromDateObj = new Date(entry.entry_date)
    const entryMonth = `${fromDateObj.getFullYear()}-${String(fromDateObj.getMonth() + 1).padStart(2, '0')}`
    const invoiceDate = getInvoiceDateForTaskMonth(entryMonth)
    const sequenceMonth = toSequenceMonth(invoiceDate)

    const { data: draftInvoice } = await supabase
      .from('invoices')
      .select('id, currency, exchange_rate')
      .eq('client_id', entry.client_id)
      .eq('status', 'draft')
      .like('invoice_number', `INV-${sequenceMonth}-%`)
      // Oldest first: the base number (INV-2612-061), not a stray "-2" duplicate.
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (draftInvoice) {
      let billing = entry.amount
      if (entry.currency !== draftInvoice.currency) {
          const invRate = draftInvoice.exchange_rate || 1
          billing = r2(entry.amount_inr / invRate)
      }

      // The cushion chosen when the expense was RECORDED, in the entry's own
      // currency. A percentage travels between currencies unchanged; a FIXED
      // amount does not, so it is converted alongside the cost it sits on —
      // ₹200 on a ₹2,000 cost stays 10% of it in every currency, rather than
      // becoming "200 dollars" when the invoice is billed in USD.
      const convert = (value: number, from: number, to: number) =>
        entryMarkupType === 'fixed' && from !== 0 ? r2(value * (to / from)) : value

      const markupInInvoiceCcy = convert(entryMarkupValue, entry.amount, billing)
      const markupInInr        = convert(entryMarkupValue, entry.amount, entry.amount_inr)

      const marked    = computeMarkup(billing,          entryMarkupType, markupInInvoiceCcy)
      const markedInr = computeMarkup(entry.amount_inr, entryMarkupType, markupInInr)

      const { error } = await supabase.from('invoice_expense_items').insert({
        invoice_id: draftInvoice.id,
        cashbook_entry_id: entry.id,
        description: entry.description || 'Expense',
        amount: marked.billed,
        amount_inr: markedInr.billed,
        currency: draftInvoice.currency || 'INR',
        original_amount: entry.amount,
        original_amount_inr: entry.amount_inr,
        markup_type: entryMarkupType,
        markup_value: markupInInvoiceCcy,
        markup_amount: marked.markupAmount
      })

      if (!error) {
        invoiceIdsToRecalculate.add(draftInvoice.id)
      }
    }
  }

  // 4. Recalculate total for affected invoices
  for (const invId of invoiceIdsToRecalculate) {
    const { data: allItems } = await supabase.from('invoice_items').select('total').eq('invoice_id', invId)
    const { data: allExps } = await supabase.from('invoice_expense_items').select('amount').eq('invoice_id', invId)
    const { data: inv } = await supabase.from('invoices').select('discount_amount, tax_amount, previous_balance').eq('id', invId).single()
    
    const taskTotal = (allItems || []).reduce((sum, it) => sum + (it.total || 0), 0)
    const expTotal = (allExps || []).reduce((sum, e) => sum + (e.amount || 0), 0)
    const discount = inv?.discount_amount || 0
    const tax = inv?.tax_amount || 0
    const prevBal = inv?.previous_balance || 0
    
    const subtotal = r2(taskTotal + expTotal)
    const total_amount = r2(subtotal - discount + tax + prevBal)
    
    await supabase.from('invoices').update({ subtotal, total_amount }).eq('id', invId)
  }

  return { success: true, updatedInvoices: invoiceIdsToRecalculate.size }
}
