import { redirect } from 'next/navigation'
import Header from '@/components/layout/header'
import { createAdminClient, fetchAll } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { loadClientBrandIndex } from '@/lib/brands/client-brand'
import { confinedBrandIds } from '@/lib/brands/restriction'
import { buildBrandAccounts, type AccountsBillItem, type AccountsOrder } from '@/lib/brands/accounts'
import { BOOKS_SPLIT_FROM, entryBrandId, type BookCtx, type BrandedRow } from '@/lib/cashbook/bill'
import { fetchJournalLines } from '@/lib/finance/journal'
import { monthRange } from '@/lib/finance/pnl'
import { todayISO } from '@/lib/utils/local-date'
import { AccountsView } from './accounts-view'

export const dynamic = 'force-dynamic'

/** Memoura's profit and loss and other accounts, read from its Cash Book entries. */
export default async function MemouraAccountsPage() {
  // The same wall as the company P&L: this is a brand's profit, not an entry list.
  const me = await loadCurrentUser().catch(() => null)
  if (!me || !(me.isAdmin || me.permissions.has('reports.view_company_financials') || me.permissions.has('reports.view'))) redirect('/dashboard')

  const admin = createAdminClient()
  const [index, confined] = await Promise.all([loadClientBrandIndex(admin), confinedBrandIds(admin, me)])
  const brand = index.brands.find(b => b.slug === 'memoura' && b.is_active)
  if (!brand || (confined.length && !confined.includes(brand.id))) redirect('/dashboard/cashbook')
  const book: BookCtx = { ...index, splitFrom: BOOKS_SPLIT_FROM }

  const [lines, tagged, orders, banks] = await Promise.all([
    fetchJournalLines(admin, { from: BOOKS_SPLIT_FROM }),
    fetchAll(admin.from('cashbook_entries').select('id, entry_date, brand_id, department_id, client_id')
      .is('deleted_at', null).gte('entry_date', BOOKS_SPLIT_FROM).order('id')),
    fetchAll(admin.from('shop_orders').select('id, order_no, customer_name, status, total, amount_paid')
      .eq('brand_id', brand.id).is('deleted_at', null).order('id')),
    fetchAll(admin.from('bank_accounts').select('id, name').order('id')),
  ])
  // Accounts with rows missing would be wrong, so a failed read is an error.
  for (const r of [tagged, orders, banks]) if (r.error) throw new Error(r.error.message)
  const mine = new Set(((tagged.data ?? []) as (BrandedRow & { id: string })[])
    .filter(e => entryBrandId(e, book) === brand.id).map(e => e.id))

  const items: AccountsBillItem[] = []
  const ids = [...mine]
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await fetchAll(admin.from('cashbook_entry_items')
      .select('id, cashbook_entry_id, amount, category, is_reusable').in('cashbook_entry_id', ids.slice(i, i + 100)).order('id'))
    if (error) throw new Error(error.message)
    for (const r of (data ?? []) as { cashbook_entry_id: string; amount: number; category: string | null; is_reusable: boolean }[]) {
      items.push({ entryId: r.cashbook_entry_id, amount: Number(r.amount) || 0, category: r.category, reusable: !!r.is_reusable })
    }
  }

  const accounts = buildBrandAccounts({
    lines: lines.filter(l => mine.has(l.id)),
    // Entries dated ahead of today are not in the statement yet.
    months: monthRange(BOOKS_SPLIT_FROM.slice(0, 7), todayISO().slice(0, 7)),
    items,
    bankNames: new Map(((banks.data ?? []) as { id: string; name: string }[]).map(b => [b.id, b.name])),
    orders: ((orders.data ?? []) as AccountsOrder[]).map(o => ({ ...o, total: Number(o.total) || 0, amount_paid: Number(o.amount_paid) || 0 })),
  })
  const since = new Date(`${BOOKS_SPLIT_FROM}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

  return (
    <div>
      <Header title={`${brand.name} Accounts`} subtitle="Profit and loss, costs and balances" />
      <AccountsView accounts={accounts} brandName={brand.name} since={since} />
    </div>
  )
}
