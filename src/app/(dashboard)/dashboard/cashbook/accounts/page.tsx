import { createAdminClient, fetchAll } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { financialVisibility } from '@/lib/permissions/strip'
import { redirect } from 'next/navigation'
import AccountsClient from './accounts-client'

export const dynamic = 'force-dynamic'

export default async function AccountsPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  const vis = financialVisibility(me)
  if (!vis.cashbookTotals) redirect('/dashboard/cashbook')   // balances = totals, not a single entry's amount

  const supabase = createAdminClient()

  const [entriesRes, accountsRes, categoriesRes] = await Promise.all([
    // Every entry, paged. Each account's balance is summed from this list, and
    // PostgREST answers with at most 1,000 rows and no word about the rest —
    // read in one request, the book's NEWEST entries (it is ordered oldest
    // first) simply stopped counting once it passed the cap. `id` after
    // `entry_date` keeps the pages from overlapping within a day.
    fetchAll(supabase
      .from('cashbook_entries')
      .select(`
        id, entry_date, type, amount, amount_inr, currency,
        description, reference, bank_account_id,
        category:cashbook_categories(id, name, type),
        bank_account:bank_accounts(id, name, type),
        allocations:cashbook_invoice_allocations!cashbook_entry_id(
          id, allocated_amount, deleted_at,
          invoice:invoices(invoice_number, client:clients(id, name))
        )
      `)
      .is('deleted_at', null)
      .order('entry_date', { ascending: true })
      .order('id',         { ascending: true })),

    supabase
      .from('bank_accounts')
      .select('id, name, type, account_number, bank_name, opening_balance, currency, is_active, display_order')
      .order('display_order')
      .order('name'),

    supabase
      .from('cashbook_categories')
      .select('id, name, type')
      .order('type').order('name'),
  ])

  // A failed read is not an empty book: a balance summed from part of the
  // entries, or without the accounts' opening balances, is a wrong number
  // shown as a right one. Fail the page instead.
  if (entriesRes.error || accountsRes.error) {
    throw new Error('Could not load the cashbook accounts. Please try again.')
  }

  return (
    <AccountsClient
      entries={(entriesRes.data  || []) as any[]}
      accounts={(accountsRes.data || []) as any[]}
      categories={(categoriesRes.data || []) as any[]}
      isAdmin={me.isAdmin}
    />
  )
}
