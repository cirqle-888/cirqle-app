import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { shopAccess } from '@/lib/shop/access'
import { loadShopStock } from '@/lib/shop/load-stock'
import StockClient from './stock-client'

export const dynamic = 'force-dynamic'

/** Stock — how many boxes, ribbons and gift items Memoura has, what the open orders need, and what to buy. */
export default async function ShopStockPage() {
  const me = await loadCurrentUser().catch(() => null)
  const admin = createAdminClient()
  const { canView, canManage } = await shopAccess(admin, me)
  if (!canView) redirect('/dashboard')
  return <StockClient data={await loadShopStock(admin).catch(() => null)} canWork={canManage} />
}
