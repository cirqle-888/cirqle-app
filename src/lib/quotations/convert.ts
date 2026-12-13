/**
 * Quotation status changes and quotation → invoice conversion.
 *
 * Moved out of the Quotations list so the list and the quotation page share
 * one implementation. The invoice number now comes from the invoices' own
 * numbering (lib/invoices/numbering: INV-<yymm>-<CODE>, then A, -2, …); the
 * list used to carry a private copy that produced INV-<yymm>-<CODE>-<seq>,
 * a format no other invoice uses.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { daysFromTodayISO, todayISO } from '@/lib/utils/local-date'
import { generateInvoiceNumber } from '@/lib/invoices/numbering'

type Client = SupabaseClient

export const QUOTATION_STATUSES = ['draft', 'sent', 'approved', 'rejected', 'converted'] as const

/** Approving or rejecting is an outcome, not a step, so the UI confirms those two first. */
export function statusNeedsConfirm(status: string): boolean {
  return status === 'approved' || status === 'rejected'
}

export async function setQuotationStatus(supabase: Client, id: string, status: string): Promise<string | null> {
  const { error } = await supabase.from('quotations').update({ status }).eq('id', id)
  return error ? error.message : null
}

export interface ConvertibleQuotation {
  id: string
  client_id: string
  currency: string
  total_amount: number
  notes?: string | null
  client?: { code?: string | null } | null
  items?: { description: string; quantity: number; unit_price: number; total: number }[] | null
}

/**
 * Create a draft invoice from an APPROVED quotation's lines and mark the
 * quotation converted. Runs server-side (quotations/actions.ts
 * convertQuotationAction) with the service-role client.
 *
 * - The quotation is claimed first (approved → converted, conditional), so a
 *   stale tab or a second click cannot create a second invoice.
 * - A foreign-currency invoice is stamped with the Settings exchange rate, and
 *   conversion is refused when there is none (rate 1 would put USD 1,000 into
 *   every rupee report as ₹1,000).
 * - If the invoice or its lines cannot be written, everything is undone.
 */
export async function convertQuotationToInvoice(supabase: Client, quo: ConvertibleQuotation): Promise<void> {
  const currency = (quo.currency || 'INR').toUpperCase()

  // 1. Exchange rate (before anything is written)
  let exchangeRate = 1
  if (currency !== 'INR') {
    const { data: rate } = await supabase.from('exchange_rates')
      .select('rate_to_inr').eq('currency', currency).maybeSingle()
    exchangeRate = Number(rate?.rate_to_inr) || 0
    if (!(exchangeRate > 0)) throw new Error(`No exchange rate for ${currency} — set it in Settings → Exchange Rates first.`)
  }

  // 2. Claim the quotation
  const { data: claimed, error: claimErr } = await supabase.from('quotations')
    .update({ status: 'converted' }).eq('id', quo.id).eq('status', 'approved').select('id')
  if (claimErr) throw claimErr
  if (!claimed?.length) throw new Error('Only an approved quotation can be converted (it may already be converted).')
  const unclaim = () => supabase.from('quotations').update({ status: 'approved' }).eq('id', quo.id)

  try {
    // 3. Quotation items
    const { data: qItems, error: itemsError } = await supabase
      .from('quotation_items')
      .select('*')
      .eq('quotation_id', quo.id)
      .order('display_order')
    if (itemsError) throw itemsError
    const items = (qItems || quo.items || []) as NonNullable<ConvertibleQuotation['items']>

    // 4. Invoice number
    const issueDate = todayISO()
    const dueDate = daysFromTodayISO(14)
    const { invoiceNumber } = await generateInvoiceNumber(supabase, new Date(), (quo.client?.code || 'CLI').toUpperCase())

    // 5. Invoice
    const { data: inv, error: invError } = await supabase
      .from('invoices')
      .insert({
        invoice_number: invoiceNumber,
        client_id: quo.client_id,
        quotation_id: quo.id,
        status: 'draft',
        issue_date: issueDate,
        due_date: dueDate,
        currency,
        exchange_rate: exchangeRate,
        total_amount: quo.total_amount,
        subtotal: quo.total_amount,
        paid_amount: 0,
        paid_amount_inr: 0,
        tax_rate: 0,
        tax_amount: 0,
        discount_amount: 0,
        previous_balance: 0,
        notes: quo.notes || '',
      })
      .select('id')
      .single()
    if (invError) throw invError

    // 6. Invoice items — never leave a header with a total and no lines.
    if (items.length > 0) {
      const { error: invItemsError } = await supabase.from('invoice_items').insert(items.map((item, index) => ({
        invoice_id: inv.id,
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        total: item.total,
        currency,
        display_order: index,
      })))
      if (invItemsError) {
        await supabase.from('invoices').delete().eq('id', inv.id)
        throw invItemsError
      }
    }
  } catch (err) {
    await unclaim()
    throw err
  }
}
