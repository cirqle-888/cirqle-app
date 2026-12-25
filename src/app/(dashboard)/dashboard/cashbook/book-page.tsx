import { redirect } from 'next/navigation'
import { getBrandFilter, inBrand } from '@/lib/brands/filter'
import { confinedBrandIds } from '@/lib/brands/restriction'
import { EMPTY_BRAND_INDEX, loadClientBrandIndex } from '@/lib/brands/client-brand'
import { BOOKS_SPLIT_FROM, entryBrandId, type BookCtx } from '@/lib/cashbook/bill'
import { createAdminClient, columnExists, fetchAll } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { financialVisibility, stripCashbookList } from '@/lib/permissions/strip'
import { PERMS } from '@/lib/permissions/keys'
import CashBookClient from './cashbook-client'
import { listPartnerOptions } from '@/lib/partners/list'
import { withoutPrivateSettings } from '@/lib/settings/company-settings'

// Shared join fragments used by both the full and legacy (pre-tags-migration) selects.
const CORE_JOINS = `
  category:cashbook_categories(id, name, type, account_code),
  bank_account:bank_accounts(id, name),
  allocations:cashbook_invoice_allocations!cashbook_entry_id(
    id,
    invoice_id,
    allocated_amount,
    deleted_at,
    invoice:invoices(invoice_number, status, due_date, total_amount, paid_amount, total_amount_inr, exchange_rate, currency, client:clients(id, name, business_partner_id))
  ),
  direct_invoice:invoices!invoice_id(
    invoice_number, status, due_date, total_amount, paid_amount, total_amount_inr, exchange_rate, currency, client:clients(id, name, business_partner_id)
  ),
  payroll_allocations:cashbook_payroll_allocations!cashbook_entry_id(
    id,
    payroll_id,
    allocated_amount,
    deleted_at,
    payroll:payroll(employee_id, net_salary, status, employee:employees(cqid))
  ),
  expense_billings:invoice_expense_items(
    id,
    invoice_id,
    invoice:invoices(invoice_number, status)
  )
`.trim()

// Tags + employee cost splits (migration 20260714160000). Kept as a separate
// fragment so a pre-migration DB can retry without it instead of erroring the
// entire entries query — Supabase fails a select outright if any embedded
// relation in it doesn't exist.
const TAGS_AND_SPLITS_JOINS = `
  tags:cashbook_entry_tags(tag:cashbook_tags(id, name)),
  employee_splits:cashbook_entry_employee_splits(id, employee_id, amount, amount_inr, employee:employees(id, cqid))
`.trim()

// Both branches are cast to `string` for `.select()` — Supabase's literal-string
// type inference otherwise tries (and fails) to unify two structurally
// different embedded-relation shapes across the retry.
const FULL_ENTRIES_SELECT: string = `*, ${CORE_JOINS}, ${TAGS_AND_SPLITS_JOINS}`
const CORE_ENTRIES_SELECT: string = `*, ${CORE_JOINS}`

async function fetchCashbookEntries(
  supabase: ReturnType<typeof createAdminClient>,
): Promise<{ data: any[] | null; error: { message: string } | null }> {
  // Paged with fetchAll: `.limit(5000)` never lifted PostgREST's 1,000-row
  // response cap, so the book silently stopped at its newest 1,000 entries —
  // and every total on the page was summed from those. `id` after the date
  // keeps the pages stable.
  let { data, error } = await fetchAll(supabase
    .from('cashbook_entries')
    .select(FULL_ENTRIES_SELECT)
    .is('deleted_at', null)
    .order('entry_date', { ascending: false })
    .order('id', { ascending: false }))

  if (error && /cashbook_entry_tags|cashbook_tags|cashbook_entry_employee_splits|schema cache/i.test(error.message || '')) {
    // Tags/splits migration not applied yet — degrade to the core select.
    ;({ data, error } = await fetchAll(supabase
      .from('cashbook_entries')
      .select(CORE_ENTRIES_SELECT)
      .is('deleted_at', null)
      .order('entry_date', { ascending: false })
      .order('id', { ascending: false })))
  }
  // On a failed page fetchAll hands back what it read before the failure; a
  // part-read book would look complete, so it stays what it was — no rows.
  return { data: error ? null : data, error: error ?? null }
}

/**
 * The Cash Book screen, server side. `brandSlug` pins it to one brand (that
 * brand's own page, e.g. /dashboard/cashbook/memoura) whatever the sidebar's
 * brand switcher says; without it the page follows the switcher.
 */
export async function CashBookPageView({ brandSlug }: { brandSlug?: string } = {}) {
  // Asked for now, used further down: the brand lens does not depend on
  // anything this page loads, and used to wait for all of it. getBrandFilter
  // is cached per request, so the later await is this same read.
  void getBrandFilter().catch(() => undefined)
  // Route is permission-gated by middleware (`cashbook.view`). Per-field ₹
  // visibility is gated below by the `cashbook.view_amounts` perm — users
  // without it can still browse entries, categories, dates, descriptions
  // but the amount column is stripped server-side.
  const me = await loadCurrentUser().catch(() => null)
  const vis = financialVisibility(me)
  const supabase = createAdminClient()

  const partnersP = listPartnerOptions(supabase)
  // Brands and each client's brand, for the brand-wise totals. Started now,
  // awaited at the end; never fails the page.
  const brandIndexP = loadClientBrandIndex(supabase).catch(() => EMPTY_BRAND_INDEX)
  const [entriesRes, categoriesRes, bankAccountsRes, exchangeRatesRes, dueInvoicesRes, employeesRes, clientsRes, creditsRes, pendingPayrollsRes, companySettingsRes, tagsRes, adAccountsRes] = await Promise.all([
    fetchCashbookEntries(supabase),
    supabase.from('cashbook_categories').select('*').order('type').order('name'),
    supabase.from('bank_accounts').select('id, name, type, is_active, is_default, currency').order('name'),
    supabase.from('exchange_rates').select('*'),
    // GATED AT THE QUERY. These three lists feed the entry form's allocation
    // pickers and every one of them carries money that this page's own
    // permission does not cover: open-invoice totals, employee credit amounts,
    // and pending payslip net salaries. They used to be fetched and shipped
    // unconditionally, so anyone holding `cashbook.view` received them in the
    // payload — including a data-entry user explicitly denied billing and
    // payroll visibility. Withheld at the source rather than hidden in the UI,
    // because hiding still ships them.
    vis.billingAmounts
      ? supabase
          .from('invoices')
          .select('id, invoice_number, status, issue_date, due_date, total_amount, paid_amount, total_amount_inr, paid_amount_inr, exchange_rate, currency, client_id, client:clients(id, name, code, business_partner_id), payments(id)')
          .in('status', ['draft', 'reviewed', 'sent', 'partial', 'overdue'])
          .order('due_date', { ascending: true })
      : Promise.resolve({ data: [] as unknown[] }),
    supabase.from('employees').select('id, cqid, role').eq('is_active', true).order('cqid'),
    supabase.from('clients').select('id, name, code, business_partner_id').eq('is_active', true).order('name'),
    vis.payrollAmounts
      ? supabase.from('credit_ledger').select('*, employee:employees(cqid)').eq('credit_type', 'given').order('credit_date', { ascending: false })
      : Promise.resolve({ data: [] as unknown[] }),
    // Pending payslips power the salary-expense picker in the entry form.
    // Filtered to status='pending' so paid payslips don't pollute the list,
    // sorted newest-first (year desc, month desc) so the auto-default lands
    // on the most recent unpaid month for the selected employee.
    vis.payrollAmounts
      ? supabase
          .from('payroll')
          .select('id, employee_id, month, year, payslip_number, net_salary, status, employee:employees(cqid)')
          .eq('status', 'pending')
          .order('year', { ascending: false })
          .order('month', { ascending: false })
      : Promise.resolve({ data: [] as unknown[] }),
    // Pull the small set of company branding keys we need on receipts so the
    // workspace's own logo/name/phone replaces the hardcoded Cirqle defaults.
    // Same pattern as invoices/page.tsx — key/value rows materialised into a
    // flat lookup in the client.
    supabase
      .from('company_settings')
      .select('key, value')
      .in('key', ['logo_url', 'logo_url_dark', 'company_name', 'company_phone', 'company_website']),
    // All known tags, for the TagPicker's autocomplete. Best-effort: `.data`
    // is null (not thrown) if the tags migration (20260714160000) isn't
    // applied yet — the `|| []` below covers it.
    supabase.from('cashbook_tags').select('id, name').order('name'),
    // Ad accounts for the rebill-cushion picker. In the batch, not after it:
    // it depends on nothing above, and as a trailing await it was a round
    // trip the page waited for on its own.
    hasPermission(me, PERMS.CASHBOOK_EDIT)
      ? supabase.from('ad_accounts').select('id, name').eq('is_active', true).order('name')
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ])

  // Materialise the key/value pairs into a flat object. Empty strings collapse
  // to undefined so the receipt renderer can use `??` for clean fallbacks.
  const companySettings = (companySettingsRes.data || []).reduce<Record<string, string>>((acc, r: any) => {
    const v = (r.value || '').toString().trim()
    if (v) acc[r.key] = v
    return acc
  }, {})

  // Strip amount + amount_inr from cashbook entries (plus nested allocation
  // totals + invoice/payroll totals on the join) when the viewer lacks
  // `cashbook.view_amounts`. The data never reaches the client's JS state.
  const initialEntries = stripCashbookList((entriesRes.data || []) as any[], vis.cashbookAmounts, vis.payrollAmounts)

  // The rebill-cushion inputs are only offered once migration 20260904150000
  // has run. Without the columns the entry still saves (the write strips
  // them), but the cushion would be silently dropped — so the form hides the
  // section rather than taking an answer it cannot keep.
  const adAccounts = (adAccountsRes.data || []) as { id: string; name: string }[]
  const markupAvailable = await columnExists(supabase, 'cashbook_entries', 'markup_type')
  // Return / Reverse needs migration 20261016100000; until then it is not offered.
  const reversalsAvailable = await columnExists(supabase, 'cashbook_entries', 'reversal_of')

  // Brand workspace / switcher: the brand's clients' money and Cirqle's own
  // entries tagged with the brand (untagged company entries count as the
  // default brand's — they are shared costs).
  const brandIndex = await brandIndexP
  const book: BookCtx = { ...brandIndex, splitFrom: BOOKS_SPLIT_FROM }
  const pinnedBrand = brandSlug ? brandIndex.brands.find(b => b.slug === brandSlug && b.is_active) ?? null : null
  if (brandSlug) {
    // No such brand, or someone confined to other brands: the main book, which
    // shows them only what they may see.
    const confined = await confinedBrandIds(supabase, me)
    if (!pinnedBrand || (confined.length && !confined.includes(pinnedBrand.id))) redirect('/dashboard/cashbook')
  }
  const brandFilter = pinnedBrand ? null : await getBrandFilter()
  const inPinned = (clientId: string | null | undefined) => !!clientId && brandIndex.clientBrand[clientId] === pinnedBrand?.id
  // Bill items and photos need migration 20261211120000.
  const billAvailable = await columnExists(supabase, 'cashbook_entries', 'bill_amount')
  // The department on an entry needs migration 20261212100000.
  const departmentAvailable = await columnExists(supabase, 'cashbook_entries', 'department_id')

  return (
    <CashBookClient
      initialEntries={pinnedBrand
        ? (initialEntries as any[]).filter(e => entryBrandId(e, book) === pinnedBrand.id)
        : brandFilter
        // A brand's own book starts when the books split; earlier entries are
        // the parent company's and show under All brands only. An entry is in
        // the brand by the SAME rule the brand totals use (entryBrandId), so
        // the brand books add up to All brands. A team view narrows further.
        ? (initialEntries as any[]).filter(e => (e.entry_date ?? '') >= BOOKS_SPLIT_FROM
            && entryBrandId(e, book) === brandFilter.brand.id
            && (!brandFilter.departmentId
              || inBrand(brandFilter, { clientId: e.client_id, brandId: e.brand_id, departmentId: e.department_id })))
        : initialEntries}
      adAccounts={adAccounts || []}
      categories={categoriesRes.data || []}
      bankAccounts={bankAccountsRes.data || []}
      exchangeRates={exchangeRatesRes.data || []}
      dueInvoices={((dueInvoicesRes.data || []) as any[]).filter(i => !pinnedBrand || inPinned(i.client_id))}
      employees={(employeesRes.data || []) as any[]}
      clients={((clientsRes.data || []) as any[]).filter(c => pinnedBrand ? inPinned(c.id) : !brandFilter || brandFilter.clientIds.has(c.id))}
      partners={await partnersP}
      outstandingCredits={(creditsRes.data || []) as any[]}
      pendingPayrolls={(pendingPayrollsRes.data || []) as any[]}
      companySettings={withoutPrivateSettings(companySettings)}
      showAmounts={vis.cashbookAmounts}
      showTotals={vis.cashbookTotals}
      markupAvailable={markupAvailable}
      reversalsAvailable={reversalsAvailable}
      brands={brandIndex.brands.filter(b => b.is_active).map(b => ({ id: b.id, name: b.name, is_default: b.is_default, short_code: b.short_code ?? null, color: b.color }))}
      clientBrand={brandIndex.clientBrand}
      departments={departmentAvailable ? brandIndex.departments : []}
      clientDept={brandIndex.clientDept}
      splitFrom={BOOKS_SPLIT_FROM}
      lockedBrandId={pinnedBrand?.id ?? brandFilter?.brand.id ?? null}
      pinnedBrandName={pinnedBrand?.name ?? null}
      lockedTeam={!!brandFilter?.departmentId}
      billAvailable={billAvailable}
      canEditEntries={hasPermission(me, PERMS.CASHBOOK_EDIT)}
      allTags={((tagsRes as any)?.data || []).map((t: any) => t.name as string)}
    />
  )
}
