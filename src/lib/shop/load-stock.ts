import type { createAdminClient } from '@/lib/supabase/admin'
import { cleanExtras, cleanItems } from '@/lib/orders/orders'
import { orderContents } from '@/lib/orders/kits'
import { SHOP_KEY } from './catalogue'
import { cleanStock, sumContents, type StockItem } from './stock'
import { cleanOption, resolveOptions, type HamperOption } from './hamper-options'

export interface ShopStock { stock: StockItem[]; /** What the open orders still need. */ open: Record<string, number>; options: HamperOption[] }

/**
 * Stock, what the open orders still need from it, and the hamper choices that
 * follow. NULL when the tables are not there yet (the code can go live before
 * migration 20270102120000 runs) or cannot be read.
 */
export async function loadShopStock(admin: ReturnType<typeof createAdminClient>): Promise<ShopStock | null> {
  const [stock, orders, options] = await Promise.all([
    admin.from('shop_stock').select('*').eq('shop', SHOP_KEY).is('deleted_at', null).order('sort'),
    admin.from('shop_orders').select('items, extras').is('deleted_at', null).is('stock_taken_at', null)
      .not('status', 'in', '(shipped,delivered,cancelled)').limit(1000),
    admin.from('shop_hamper_options').select('*').eq('shop', SHOP_KEY),
  ])
  if (stock.error || orders.error || options.error) return null
  const items = ((stock.data ?? []) as Record<string, unknown>[]).map(cleanStock)
  const open = sumContents((orders.data ?? []).map(o => orderContents({ items: cleanItems(o.items), extras: cleanExtras(o.extras) })))
  const rows = ((options.data ?? []) as Record<string, unknown>[]).map(cleanOption).filter(r => r !== null)
  return { stock: items, open, options: resolveOptions(rows, items, open) }
}
