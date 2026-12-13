/**
 * Pricing fill: works out what a task bills, saves it, and carries it through to
 * contribution earnings, draft invoices, derived tasks, pending payroll and the
 * analytics cache.
 *
 * For server code only. It asks for no permission and prices whatever it is
 * told to, so it must never be exported from a 'use server' file: that would let
 * any browser call it. Each caller settles who may do this before it gets here:
 *   • serverFillTaskBilling (tasks/actions.ts), the browser's way in, checks the
 *     permission and reads client, service and quantity from the task row;
 *   • My Work prices behind its own guards;
 *   • the WhatsApp flyer job runs from a signed webhook or the cron, with nobody
 *     signed in.
 */

import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { computeInr } from '@/lib/calculations/currency'
import { recalcTaskCommissions, syncDraftInvoices } from '@/lib/sync/integrity'
import { computeTaskAmount, computeVariantAmount, resolvePricingType, variantInr } from '@/lib/tasks/pricing'
import { isDerivedTask } from '@/lib/tasks/derived-billing'
import { recomputeDerivedTask, resyncDerivedForSource } from '@/lib/tasks/derived-billing-sync'
import { invalidateAnalyticsForDates } from '@/lib/analytics/invalidate'
import { recalculatePayrollForMonth } from '@/app/(dashboard)/dashboard/payroll/actions'

/** An amount in `currency`, in rupees at the current rate. 1:1 when there is no rate. */
export async function toInr(
  admin: ReturnType<typeof createAdminClient>,
  amount: number,
  currency: string | null | undefined,
): Promise<number> {
  if (!currency || currency === 'INR') return amount
  const { data } = await admin
    .from('exchange_rates')
    .select('rate_to_inr')
    .eq('currency', currency)
    .maybeSingle()
  return computeInr(amount, data?.rate_to_inr ?? 1)
}

export async function fillTaskBilling(
  taskId:    string,
  clientId:  string | null,
  serviceId: string | null,
  quantity:  number,
): Promise<void> {
  const admin = createAdminClient()

  // A derived task ("Handling = 30% of posters") is priced by its RULE, not by
  // the pricing matrix — running the matrix fill on one would overwrite the
  // computed amount with a list price. This is also how a freshly created
  // derived task gets its first amount, since the Add form asks for it.
  const { data: selfRow } = await admin
    .from('tasks').select('billing_mode, parent_task_id, billing_percent').eq('id', taskId).maybeSingle()
  const self = selfRow as { billing_mode?: string | null; parent_task_id?: string | null; billing_percent?: number | null } | null
  if (isDerivedTask(self)) {
    await recomputeDerivedTask(admin as never, taskId, 'rule saved')
    return
  }

  const price = await resolveFillPrice(admin, self, clientId, serviceId, quantity || 1)
  if (!price) return

  await admin.from('tasks').update({
    billing_amount:     price.amount,
    billing_amount_inr: price.inr,
    currency:           price.currency,
  }).eq('id', taskId)

  // Cascade: keep contribution earnings, draft invoices, and pending payroll in
  // sync with the new billing — so a corrected price flows everywhere.
  await recalcTaskCommissions(taskId)
  await syncDraftInvoices(taskId)

  const { data: priced } = await admin
    .from('tasks').select('client_id, service_id, task_date, billing_mode').eq('id', taskId).maybeSingle()
  const task = priced as {
    client_id: string | null; service_id: string | null
    task_date: string | null; billing_mode: string | null
  } | null
  if (!task) return

  // …and any derived task billing a percentage of this one.
  try {
    await resyncDerivedForSource(admin as never, {
      clientId: task.client_id, serviceId: task.service_id,
      taskDate: task.task_date, billingMode: task.billing_mode,
    }, 'source task priced')
  } catch { /* derived billing is additive — never break the primary write */ }

  if (!task.task_date) return
  const d = new Date(task.task_date)
  // This one is a server action that asks for payroll.edit, so it only does
  // something when the person signed in holds it. With nobody signed in (the
  // WhatsApp job), or for anyone else, it refuses and the answer is dropped:
  // pending payslips catch up at the next recalculation, and Mark Paid works
  // the figures out again from the sources.
  void recalculatePayrollForMonth({ month: d.getMonth() + 1, year: d.getFullYear(), source: 'task_edit' }).catch(() => {})
  try { await invalidateAnalyticsForDates([task.task_date]) } catch { /* the 24h TTL still applies */ }
}

/**
 * What fillTaskBilling writes, or null to leave the task alone.
 *
 * A variant priced as a percentage of its parent (revision, size, concept) is
 * priced from the PARENT, in the parent's currency — never from the matrix,
 * which would bill a 15% resize at the full service price. Everything else
 * uses the per-client Pricing Matrix, then the service default.
 */
async function resolveFillPrice(
  admin: ReturnType<typeof createAdminClient>,
  self: { billing_mode?: string | null; parent_task_id?: string | null; billing_percent?: number | null } | null,
  clientId: string | null,
  serviceId: string | null,
  qty: number,
): Promise<{ amount: number; inr: number; currency: string } | null> {
  if (!serviceId) return null

  const { data: svc } = await admin
    .from('services')
    .select('default_price, default_currency, pricing_type')
    .eq('id', serviceId)
    .maybeSingle()
  if (!svc) return null

  // Percentage-of-spend needs the client's ad spend, which isn't available
  // here, so we leave that billing alone rather than guess.
  const pt = resolvePricingType(svc.pricing_type)
  if (pt === 'percentage_of_spend') return null

  if (self?.parent_task_id && (self.billing_mode === 'percent_of_parent' || self.billing_mode === 'parameter_driven')) {
    const { data: parentRow } = await admin
      .from('tasks').select('billing_amount, billing_amount_inr, quantity, currency')
      .eq('id', self.parent_task_id).maybeSingle()
    const parent = parentRow as { billing_amount: number | null; billing_amount_inr: number | null; quantity: number | null; currency: string | null } | null
    if (!parent) return null
    const amount = computeVariantAmount({ parent, percent: self.billing_percent ?? 0, pricingType: pt, quantity: qty, hours: qty })
    if (amount <= 0) return null
    return { amount, inr: variantInr(amount, parent), currency: parent.currency || 'INR' }
  }

  // Resolve the UNIT price + currency: the per-client Pricing Matrix wins;
  // otherwise the service default. NOTE: both are *per creative / per unit* —
  // quantity is applied below.
  let unitPrice: number | null = svc.default_price ?? null
  let unitCurrency = svc.default_currency || 'INR'
  if (clientId) {
    const { data: cp } = await admin
      .from('client_service_pricing')
      .select('price, currency')
      .eq('client_id', clientId)
      .eq('service_id', serviceId)
      .maybeSingle()
    if (cp?.price != null) { unitPrice = cp.price; unitCurrency = cp.currency || unitCurrency }
  }
  if (unitPrice == null || unitPrice <= 0) return null

  // billing_amount is the TOTAL for the task, computed by the SHARED pricing
  // engine so this auto-fill can never drift from what the task forms show.
  const amount = computeTaskAmount({ pricingType: pt, unitPrice, quantity: qty, hours: qty })
  if (amount <= 0) return null
  return { amount, inr: await toInr(admin, amount, unitCurrency), currency: unitCurrency }
}
