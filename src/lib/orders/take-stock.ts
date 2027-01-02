import type { createAdminClient } from '@/lib/supabase/admin'
import { SHOP_KEY } from '@/lib/shop/catalogue'
import { cleanStock, orderLines } from '@/lib/shop/stock'
import { orderContents } from './kits'
import { cleanExtras, cleanItems } from './orders'

/**
 * Work out what an order uses and take it out of stock, once. The amounts are
 * worked out here, never sent by the browser; the database function makes sure
 * an order is taken only one time.
 */
export async function takeOrderStock(admin: ReturnType<typeof createAdminClient>, orderId: string, by: string | null): Promise<{ ok: boolean; error?: string }> {
  const [order, stock] = await Promise.all([
    admin.from('shop_orders').select('items, extras').eq('id', orderId).is('deleted_at', null).maybeSingle(),
    admin.from('shop_stock').select('*').eq('shop', SHOP_KEY).is('deleted_at', null),
  ])
  if (order.error || stock.error) return { ok: false, error: (order.error ?? stock.error)!.message }
  if (!order.data) return { ok: false, error: 'Order not found.' }
  const contents = orderContents({ items: cleanItems(order.data.items), extras: cleanExtras(order.data.extras) })
  const lines = orderLines(((stock.data ?? []) as Record<string, unknown>[]).map(cleanStock), contents)
  const { data, error } = await admin.rpc('shop_order_take_stock', {
    p_order: orderId, p_lines: lines.map(l => ({ stock_id: l.item.id, qty: l.qty })), p_by: by,
  })
  if (error) return { ok: false, error: error.message }
  return data === true ? { ok: true } : { ok: false, error: 'Stock was already taken for this order.' }
}
