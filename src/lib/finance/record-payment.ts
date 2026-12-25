import { createAdminClient } from '@/lib/supabase/admin'
import { retryWithoutScope, withoutScope } from '@/lib/finance/classify'
import { logActivity } from '@/lib/activity/log'
import { cashbookLockError } from '@/lib/cashbook/lock'

export interface RecordInvoicePaymentInput {
  invoiceId:       string
  invoiceNumber:   string
  clientId:        string | null
  clientCode:      string | null   // used for receipt number generation
  clientName:      string | null
  // Payment details
  amount:          number   // in payForm.currency
  currency:        string
  amountInr:       number   // INR base
  exchangeRate:    number
  rateSource:      string
  rateDate:        string
  paymentDate:     string
  paymentMethod:   string
  reference:       string | null
  notes:           string | null
  bankAccountId:   string | null
  // Invoice balance updates
  newPaid:         number
  newPaidInr:      number
  newStatus:       string
  // Deltas for the ATOMIC path
  appliedInvoiceCcy?: number
  appliedInr?:        number
  // Category
  categoryId:      string | null
  // Caller
  employeeId:      string | null
}

export interface RecordPaymentResult {
  ok: boolean
  error?: string
  /**
   * The payment is saved, but the Cash Book side is not complete. The caller
   * must show this instead of a plain "recorded" message.
   */
  warning?: string
  data?: { paymentId: string; cashbookEntryId: string | null; receiptNumber: string | null }
}

export async function recordPayment(
  input: RecordInvoicePaymentInput
): Promise<RecordPaymentResult> {
  const admin = createAdminClient()

  // The receipt lands in the cash book on the payment date, so the month lock
  // applies here as it does on the Cash Book page and in the Shortcut. Checked
  // before the payment row is written, so a refusal leaves nothing behind.
  const lockErr = await cashbookLockError(admin, [input.paymentDate])
  if (lockErr) return { ok: false, error: lockErr }

  // 1. Insert payment row
  const { data: pmt, error: pmtErr } = await admin
    .from('payments')
    .insert({
      invoice_id:      input.invoiceId,
      amount:          input.amount,
      currency:        input.currency,
      exchange_rate:   input.exchangeRate,
      amount_inr:      input.amountInr,
      rate_source:     input.rateSource,
      rate_date:       input.rateDate,
      payment_date:    input.paymentDate,
      payment_method:  input.paymentMethod,
      reference:       input.reference || null,
      notes:           input.notes || null,
      bank_account_id: input.bankAccountId || null,
    })
    .select('id')
    .single()

  if (pmtErr || !pmt) return { ok: false, error: pmtErr?.message ?? 'Payment insert failed' }

  // The payment row is saved from here on. If the invoice then cannot be
  // updated, the row is taken back out: payments cannot be deleted from the
  // screen, so a row left behind would show as one more receipt on the
  // client's statement once the user tries again.
  const failAndRemovePayment = async (message: string): Promise<RecordPaymentResult> => {
    const { error: delErr } = await admin.from('payments').delete().eq('id', pmt.id)
    if (!delErr) return { ok: false, error: message }
    console.error('[recordPayment] payment row left behind after a failed invoice update:', delErr)
    return {
      ok: false,
      error: `${message}. A payment row was saved and could not be removed, so check this invoice's payments before recording it again.`,
    }
  }

  // 2. Update invoice paid_amount / status.
  let balanceUpdated = false
  if (typeof input.appliedInvoiceCcy === 'number' && typeof input.appliedInr === 'number') {
    const { error: rpcErr } = await (admin as any).rpc('increment_invoice_paid', {
      p_invoice_id: input.invoiceId,
      p_delta:      input.appliedInvoiceCcy,
      p_delta_inr:  input.appliedInr,
    })
    if (!rpcErr) {
      balanceUpdated = true
    } else if (rpcErr.code !== 'PGRST202' && !/function .* does not exist/i.test(rpcErr.message ?? '')) {
      return failAndRemovePayment(rpcErr.message)
    }
  }
  if (!balanceUpdated) {
    const { error: invErr } = await admin
      .from('invoices')
      .update({
        paid_amount:     input.newPaid,
        paid_amount_inr: input.newPaidInr,
        status:          input.newStatus,
      })
      .eq('id', input.invoiceId)

    if (invErr) return failAndRemovePayment(invErr.message)
  }

  // 3. Generate receipt number
  let receiptNumber: string | null = null
  try {
    const { data: rcpt } = await (admin as any).rpc('generate_receipt_number', {
      p_entry_date:  input.paymentDate,
      p_client_code: input.clientCode?.toUpperCase() || null,
    })
    receiptNumber = rcpt || null
  } catch {}

  // 4. Create cashbook inflow entry
  const description = `Invoice payment — ${input.invoiceNumber}${input.clientName ? ` (${input.clientName})` : ''}`
  // No `created_by` — deliberately, even though `input.employeeId` is right
  // there. That column marks hand-typed cash-book rows for the per-entry
  // ownership basis; this row is a by-product of recording a payment, work
  // already paid through the `collected`-basis programme. Attributing it would
  // pay twice for one act.
  const paymentRow = {
    type:            'inflow',
    category_id:     input.categoryId || null,
    bank_account_id: input.bankAccountId || null,
    amount:          input.amount,
    currency:        input.currency,
    amount_inr:      input.amountInr,
    exchange_rate:   input.exchangeRate,
    rate_source:     input.rateSource,
    rate_date:       input.rateDate,
    entry_date:      input.paymentDate,
    description,
    reference:       input.reference || null,
    invoice_id:      input.invoiceId,
    client_id:       input.clientId || null,
    receipt_number:  receiptNumber,
    scope:           input.clientId ? ('client' as const) : null,
  }
  const { data: entry, error: entryErr } = await retryWithoutScope(strip =>
    admin
      .from('cashbook_entries')
      .insert(strip ? withoutScope(paymentRow) : paymentRow)
      .select('id')
      .single()
  )

  void logActivity({
    actorId: input.employeeId, entityType: 'invoice', entityId: input.invoiceId,
    action: 'payment_received', category: 'billing', clientId: input.clientId ?? null,
    detail: { label: input.invoiceNumber, amount: input.amount, currency: input.currency, status: input.newStatus },
  })

  if (entryErr || !entry) {
    // The payment and the invoice balance are saved; the Cash Book has nothing.
    // The balance is rebuilt from Cash Book allocations whenever one changes,
    // so until the receipt is added there this payment can drop off the
    // invoice again. Say so. The receipt number is not handed out either: it
    // lives on the Cash Book entry, and no entry carries it.
    console.error('[recordPayment] cashbook entry insert failed:', entryErr)
    return {
      ok: true,
      warning: `The payment is saved on ${input.invoiceNumber}, but it was not added to the Cash Book${entryErr?.message ? ` (${entryErr.message})` : ''}. Add this receipt in the Cash Book and allocate it to the invoice.`,
      data: { paymentId: pmt.id, cashbookEntryId: null, receiptNumber: null },
    }
  }

  // 5. Link the entry to the invoice.
  // The database links an entry that is inserted with an invoice_id by itself
  // (auto_create_allocation_on_entry), and refuses a second link for the same
  // money ("Over-allocation detected"). This step used to insert a link every
  // time and ignore the answer, so on such a database it failed on every
  // payment, unseen, and on one without that trigger a real failure was unseen
  // too. Now: look first, insert only when the link is missing, and report a
  // link that is really not there.
  const linkExists = async (): Promise<boolean> => {
    const { data, error } = await admin
      .from('cashbook_invoice_allocations')
      .select('id')
      .eq('cashbook_entry_id', entry.id)
      .eq('invoice_id', input.invoiceId)
      .is('deleted_at', null)
      .limit(1)
    return !error && (data?.length ?? 0) > 0
  }

  if (!(await linkExists())) {
    const { error: allocErr } = await admin.from('cashbook_invoice_allocations').insert({
      cashbook_entry_id:  entry.id,
      invoice_id:         input.invoiceId,
      allocated_amount:   input.amountInr,
    })
    // A refusal can still mean the link is there (the first look failed, or
    // the trigger's row landed in between), so look once more before warning.
    if (allocErr && !(await linkExists())) {
      console.error('[recordPayment] allocation insert failed:', allocErr)
      return {
        ok: true,
        warning: `The receipt is in the Cash Book, but it was not linked to ${input.invoiceNumber} (${allocErr.message}). Open it in the Cash Book and allocate it to the invoice.`,
        data: { paymentId: pmt.id, cashbookEntryId: entry.id, receiptNumber },
      }
    }
  }

  return { ok: true, data: { paymentId: pmt.id, cashbookEntryId: entry.id, receiptNumber } }
}
