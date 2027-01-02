import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { loadShopStock } from '@/lib/shop/load-stock'
import StockClient from './stock-client'

export const dynamic = 'force-dynamic'

/** Stock — how many boxes, ribbons and gift items Memoura has, what the open orders need, and what to buy. */
export default async function ShopStockPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me || !(me.isAdmin || hasPermission(me, PERMS.ORDERS_VIEW))) redirect('/dashboard')
  const admin = createAdminClient()
  const canWork = me.isAdmin || hasPermission(me, PERMS.ORDERS_MANAGE)
  return <StockClient data={await loadShopStock(admin).catch(() => null)} canWork={canWork} />
}
