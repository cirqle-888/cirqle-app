import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser } from '@/lib/permissions/check'
import { shopAccess } from '@/lib/shop/access'
import { SHOP_KEY } from '@/lib/shop/catalogue'
import { cleanCosting } from '@/lib/shop/costing'
import CostsClient from './costs-client'

export const dynamic = 'force-dynamic'

/**
 * Costs & Plans — what each Memoura hamper costs to make, its plans, and what
 * is left from each price. Internal: cost and margin are shown only to people
 * who manage orders, not to everyone who can see them.
 */
export default async function ShopCostsPage() {
  const me = await loadCurrentUser().catch(() => null)
  const admin = createAdminClient()
  const { canManage } = await shopAccess(admin, me)
  if (!canManage) redirect('/dashboard')

  const { data, error } = await admin
    .from('shop_costings').select('*').eq('shop', SHOP_KEY).is('deleted_at', null).order('sort', { ascending: true })

  // Probed, not assumed: safe to deploy before 20270102090000_shop_costings runs.
  return <CostsClient costings={((data ?? []) as Record<string, unknown>[]).map(cleanCosting)} notSetUp={!!error} />
}
