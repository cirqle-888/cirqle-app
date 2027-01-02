import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { shopAccess } from '@/lib/shop/access'
import { loadBrands } from '@/lib/brands/load'
import { resolveBrandLens } from '@/lib/brands/lens'
import { cleanTask, toShopOrder, type ShopOrder } from '@/lib/orders/orders'
import { loadShopStock } from '@/lib/shop/load-stock'
import { cleanDate, type SavedCustomer } from '@/lib/orders/customers'
import { todayISO } from '@/lib/utils/local-date'
import OrdersClient from './orders-client'

export const dynamic = 'force-dynamic'

/**
 * Orders — retail orders for Cirqle's own product brands (Memoura).
 *
 * Buyers are members of the public, not clients, and their name, phone and
 * address are personal data: `shop_orders` is server-only (RLS, no browser
 * grants), so this page reads with the service role behind orders.view and
 * hands plain props to the client. All writes are in actions.ts.
 */
export default async function OrdersPage() {
  const me = await loadCurrentUser().catch(() => null)
  const admin = createAdminClient()
  const { canView, canManage, onlyBrandId } = await shopAccess(admin, me)
  if (!canView) redirect('/dashboard')

  const [brands, lens, shopStock] = await Promise.all([
    loadBrands(admin).catch(() => []),
    resolveBrandLens(admin).catch(() => null),
    // NULL before 20270102120000_shop_checklists_stock runs: the page then works as before.
    loadShopStock(admin).catch(() => null),
  ])
  // The brand this screen sells for: the one being looked at, else Memoura.
  // A Memoura team member is held to Memoura, whatever the switcher says.
  const brandId = onlyBrandId ?? lens?.brand.id ?? null
  const shopBrand = brands.find(b => b.id === brandId) ?? brands.find(b => b.slug === 'memoura') ?? null

  let query = admin
    .from('shop_orders')
    .select(shopStock ? '*, tasks:shop_order_tasks(*, employee:employees(cqid))' : '*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(500)
  if (brandId) query = query.eq('brand_id', brandId)
  let savedQuery = admin.from('shop_customers').select('id, phone_key, name, birthday, anniversary, notes').limit(5000)
  if (brandId) savedQuery = savedQuery.eq('brand_id', brandId)
  const [{ data, error }, savedRes, accountsRes] = await Promise.all([
    query,
    savedQuery,
    canManage
      ? admin.from('bank_accounts').select('id, name, currency, is_active, is_default').order('name')
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
  ])
  // Probed too: before 20270102100000_shop_customers_and_cashbook runs there are no saved details.
  const customersSetUp = !savedRes.error
  const saved: SavedCustomer[] = ((savedRes.data ?? []) as Record<string, unknown>[]).map(r => ({
    id: String(r.id), phone_key: String(r.phone_key),
    name: (r.name as string | null) ?? null,
    birthday: cleanDate(r.birthday), anniversary: cleanDate(r.anniversary),
    notes: (r.notes as string | null) ?? null,
  }))
  // Money on an order is in rupees, so only rupee accounts can take it.
  const accounts = ((accountsRes.data ?? []) as Record<string, unknown>[])
    .filter(a => a.is_active !== false && (!a.currency || a.currency === 'INR'))
    .map(a => ({ id: String(a.id), name: String(a.name ?? 'Account'), isDefault: !!a.is_default }))

  // Probed, not assumed: safe to deploy before 20261122180000_shop_orders runs.
  const notSetUp = !!error
  const orders: ShopOrder[] = ((data ?? []) as unknown as Record<string, unknown>[]).map(r => ({
    ...toShopOrder(r),
    tasks: ((r.tasks ?? []) as Record<string, unknown>[]).map(cleanTask).sort((a, b) => a.sort - b.sort),
  }))

  return (
    <OrdersClient
      orders={orders}
      canManage={canManage}
      shopStock={shopStock}
      notSetUp={notSetUp}
      brand={shopBrand ? { id: shopBrand.id, name: shopBrand.name } : null}
      saved={saved}
      customersSetUp={customersSetUp}
      accounts={accounts}
      today={todayISO()}
    />
  )
}
