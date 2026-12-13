'use server'

import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { createAdminClient } from '@/lib/supabase/admin'
import { convertQuotationToInvoice } from '@/lib/quotations/convert'

/**
 * Quotations are written from the browser (lib/quotations/save), which leaves
 * the client router cache (staleTimes.dynamic = 30s) holding the list as it
 * was. Called after every write so going back to the list shows the change.
 */
export async function revalidateQuotations() {
  revalidatePath('/dashboard/quotations', 'layout')
}

/**
 * Convert an approved quotation into a draft invoice, server-side behind
 * billing.edit (was a browser-client write). See convertQuotationToInvoice.
 */
export async function convertQuotationAction(quotationId: string): Promise<{ ok: boolean; error?: string }> {
  const guard = await requirePermission(PERMS.BILLING_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { data: quo, error } = await admin.from('quotations')
    .select('id, client_id, currency, total_amount, notes, client:clients(code)')
    .eq('id', quotationId).single()
  if (error || !quo) return { ok: false, error: error?.message ?? 'Quotation not found' }
  try {
    const client = Array.isArray(quo.client) ? quo.client[0] : quo.client
    await convertQuotationToInvoice(admin, { ...quo, client: client ?? null })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : (err as { message?: string })?.message ?? 'Conversion failed' }
  }
  revalidatePath('/dashboard/quotations', 'layout')
  revalidatePath('/dashboard/invoices')
  return { ok: true }
}
