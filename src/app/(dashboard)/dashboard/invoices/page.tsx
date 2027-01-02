import { getBrandFilter, inBrand } from '@/lib/brands/filter'
import { createAdminClient } from '@/lib/supabase/server'
import { withDraftFlag } from '@/lib/clients/draft'
import { withoutInHouse } from '@/lib/brands/in-house'
import { loadInHouseIndex } from '@/lib/brands/in-house-load'
import { loadCurrentUser } from '@/lib/permissions/check'
import { financialVisibility, stripInvoiceList } from '@/lib/permissions/strip'
import { getPendingPricing } from '@/lib/pricing/pending'
import { PricingPendingBanner } from '@/components/pricing/pricing-pending-banner'
import { getCompanySettings, withoutPrivateSettings } from '@/lib/settings/company-settings'
import { loadAgreementBreakdowns } from '@/lib/packages/invoice-breakdown'
import InvoicesClient from './invoices-client'
import { INVOICE_LIST_LIMIT } from '@/lib/invoices/list-limit'
import { listPartnerOptions } from '@/lib/partners/list'

export const dynamic = 'force-dynamic'

export default async function InvoicesPage() {
  // Asked for now, used further down: the brand lens does not depend on
  // anything this page loads, and used to wait for all of it. getBrandFilter
  // is cached per request, so the later await is this same read.
  void getBrandFilter().catch(() => undefined)
  // Route is permission-gated by middleware (`billing.view_invoices`).
  // Per-field financial visibility (totals, line pricing, payments) is gated
  // below by stripping fields from the payload when the user lacks the
  // corresponding `billing.view_amounts` / `billing.view_line_pricing` perm.
  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)
  const supabase = createAdminClient()

  // Pending-to-price banner — only for users who can see invoice amounts/pricing.
  const canSeePricing = (me?.isAdmin ?? false) || vis.billingAmounts || vis.billingLinePricing

  const partnersP = listPartnerOptions(supabase)
  // In-house brand clients are never invoiced: kept out of every invoice picker.
  const inHouseP = loadInHouseIndex(supabase)
  const [invoicesRes, clientsRes, bankRes, servicesRes, settingsRes, ratesRes, categoriesRes, serviceColumnDefaults, pendingPricing] = await Promise.all([
    // The list query. `items` and `cashbook_invoice_allocations` are
    // deliberately NOT joined here: measured across 270 invoices they were
    // 988 KB and 154 KB of a 1375 KB payload, and nothing on the LIST needs
    // either — only the selected invoice's detail panel, the PDF, a statement
    // or a bulk task-status update does. Those pull them through
    // getInvoiceDetails() instead, which keeps the line-pricing permission
    // strip on a path that can enforce it. Dropping them takes the payload to
    // ~264 KB. `items(count)` keeps the "N tasks" badge on each row.
    // Caps at 500 most-recent invoices to bound the payload.
    supabase
      .from('invoices')
      .select(`
        *,
        client:clients(id, name, code, phone, email, address, country, business_partner_id),
        item_count:invoice_items(count),
        payments(id, amount, currency, exchange_rate, amount_inr, payment_date, payment_method, reference, notes),
        expense_items:invoice_expense_items(id, cashbook_entry_id, description, amount, amount_inr, currency, original_amount, original_amount_inr, markup_type, markup_value, markup_amount, notes)
      `)
      .order('created_at', { ascending: false })
      .limit(INVOICE_LIST_LIMIT),
    // is_draft: trial clients are kept out of every invoice picker and the
    // batch generator until approved (falls back pre-migration).
    withDraftFlag(x => supabase
      .from('clients')
      .select(`id, name, code, phone, email, address, default_currency, business_partner_id${x}`)
      .eq('is_active', true)
      .order('name')),
    supabase
      .from('bank_accounts')
      .select('id, name, is_default')
      .eq('is_active', true),
    supabase
      .from('services')
      .select('id, name')
      .eq('is_active', true)
      .order('name'),
    // EGRESS: shared 5-minute cache. The unfiltered select used to drag the
    // base64 branding blobs across on every render of this page.
    getCompanySettings(),
    supabase
      .from('exchange_rates')
      .select('*'),
    supabase
      .from('cashbook_categories')
      .select('*')
      .order('type')
      .order('name'),
    // The client's standing rule for the printed Service column, fetched on
    // its own and tolerantly ON PURPOSE. Folding `invoice_show_services` into
    // the main invoice join would take the whole page down with a "column does
    // not exist" until migration 20260902100000 is applied; a separate query
    // that is allowed to fail just leaves every client on the default instead.
    // In the batch rather than after it: it depends on nothing above, and as a
    // trailing await it was a full round trip the page waited for alone.
    (async () => {
      try {
        const r = await supabase.from('clients').select('id, invoice_show_services')
        if (r.error) return new Map<string, boolean>()
        return new Map<string, boolean>(
          (r.data as { id: string; invoice_show_services: boolean | null }[])
            .map(c => [c.id, c.invoice_show_services === true]),
        )
      } catch {
        return new Map<string, boolean>()
      }
    })(),
    canSeePricing ? getPendingPricing(supabase) : Promise.resolve({ clients: [], services: [], total: 0 }),
  ])

  // Already a key→value map (getCompanySettings).
  const settings: Record<string, string> = settingsRes

  // Server-side strip: when the user lacks view_amounts and/or view_line_pricing,
  // the corresponding ₹ fields are deleted from the payload BEFORE serialisation
  // so they never appear in the RSC stream, network response, or DevTools state.
  const initialInvoices = stripInvoiceList(
    (invoicesRes.data || []) as any[],
    { amounts: vis.billingAmounts, linePricing: vis.billingLinePricing },
  )

  for (const inv of initialInvoices as { client?: { id: string; invoice_show_services?: boolean } | null }[]) {
    if (inv.client?.id) inv.client.invoice_show_services = serviceColumnDefaults.get(inv.client.id) === true
  }

  // Agreement breakdowns: a package fee replaces the task lines it covers, so
  // the covered work has no rows left to render. Rebuilt here (display only) so
  // both the invoice panel and the PDF can show what an agreement included.
  // Three small queries for the whole page — see loadAgreementBreakdowns.
  const serviceNames = new Map(
    (servicesRes.data || []).map((s: { id: string; name: string }) => [s.id, s.name]),
  )
  const agreementBreakdowns = await loadAgreementBreakdowns(
    supabase,
    initialInvoices as any[],
    serviceNames,
  )

  // Brand workspace / switcher: only that brand's clients' invoices.
  const brandFilter = await getBrandFilter()

  return (
    <>
    <InvoicesClient
      notice={canSeePricing ? <PricingPendingBanner clients={pendingPricing.clients} services={pendingPricing.services} /> : null}
      initialInvoices={brandFilter ? (initialInvoices as any[]).filter(i => inBrand(brandFilter, { clientId: i.client_id })) : initialInvoices}
      clients={withoutInHouse((clientsRes.data || []) as any[], await inHouseP).filter(c => !c.is_draft && (!brandFilter || brandFilter.clientIds.has(c.id)))}
      draftClientIds={((clientsRes.data || []) as any[]).filter(c => c.is_draft).map(c => c.id as string)}
      partners={await partnersP}
      bankAccounts={bankRes.data || []}
      cashbookCategories={categoriesRes.data || []}
      services={servicesRes.data || []}
      companySettings={withoutPrivateSettings(settings)}
      exchangeRates={ratesRes.data || []}
      agreementBreakdowns={agreementBreakdowns}
      visibility={{
        amounts:     vis.billingAmounts,
        linePricing: vis.billingLinePricing,
        totals:      (me?.isAdmin ?? false) || vis.billingTotals,
      }}
    />
    </>
  )
}
