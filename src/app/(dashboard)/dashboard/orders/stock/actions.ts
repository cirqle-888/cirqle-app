'use server'

/**
 * Stock server actions — the write path for /dashboard/orders/stock. Counts
 * change only through the database function shop_stock_change, which locks the
 * row and writes the history line in the same step.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser } from '@/lib/permissions/check'
import { requireShop, shopAccess } from '@/lib/shop/access'
import { revalidatePath } from 'next/cache'
import { SHOP_KEY } from '@/lib/shop/catalogue'
import { cleanStock, type StockItem, type StockReason } from '@/lib/shop/stock'

const REVALIDATE = '/dashboard/orders/stock'
interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

export interface StockInput { id: string | null; name: string; grp: string; unit: string; low_at: string; uses: Record<string, number>; note: string }

/** Add a stock item or change its details. The count is never changed here. */
export async function saveStockItem(input: StockInput): Promise<ActionResult<StockItem>> {
  const guard = await requireShop()
  if (!guard.ok) return { ok: false, error: guard.error }
  const c = cleanStock({ ...input })
  if (!c.name) return { ok: false, error: 'Give it a name.' }
  const row = { name: c.name, grp: c.grp, unit: c.unit, low_at: c.low_at, uses: c.uses, note: c.note }
  const admin = createAdminClient()
  const q = input.id
    ? admin.from('shop_stock').update(row).eq('id', input.id).eq('shop', SHOP_KEY).is('deleted_at', null)
    : admin.from('shop_stock').insert({ ...row, shop: SHOP_KEY, sort: 1000 })
  const { data, error } = await q.select('*').maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: 'This stock item no longer exists.' }
  revalidatePath(REVALIDATE)
  return { ok: true, data: cleanStock(data as Record<string, unknown>) }
}

/** Bought (adds), used or damaged (takes away) or counted (sets the number). */
export async function changeStock(id: string, reason: 'bought' | 'used' | 'count', amount: string, note: string): Promise<ActionResult<{ on_hand: number }>> {
  const guard = await requireShop()
  if (!guard.ok) return { ok: false, error: guard.error }
  const n = Number(amount)
  if (amount.trim() === '' || !Number.isFinite(n) || n < 0 || n > 999_999) return { ok: false, error: 'Enter a number.' }
  const { data, error } = await createAdminClient().rpc('shop_stock_change', {
    p_stock: id, p_amount: Math.round(n * 100) / 100, p_reason: reason, p_note: note.trim().slice(0, 200) || null, p_by: guard.employeeId || null,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true, data: { on_hand: Number(data) } }
}

export async function deleteStockItem(id: string): Promise<ActionResult> {
  const guard = await requireShop()
  if (!guard.ok) return { ok: false, error: guard.error }
  const { error } = await createAdminClient().from('shop_stock').update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('shop', SHOP_KEY)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

export interface StockMove { id: string; change: number; balance: number; reason: StockReason; note: string | null; created_at: string; order_no: string | null; cqid: string | null }

/** The last changes to one item. */
export async function stockHistory(id: string): Promise<ActionResult<StockMove[]>> {
  const admin = createAdminClient()
  const me = await loadCurrentUser().catch(() => null)
  const access = await shopAccess(admin, me).catch(() => null)
  if (!access?.canView) return { ok: false, error: 'You do not have access to stock.' }
  const { data, error } = await admin.from('shop_stock_moves')
    .select('id, change, balance, reason, note, created_at, order:shop_orders(order_no), employee:employees(cqid)')
    .eq('stock_id', id).order('created_at', { ascending: false }).limit(20)
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: ((data ?? []) as unknown as Record<string, unknown>[]).map(r => ({
    id: String(r.id), change: Number(r.change), balance: Number(r.balance), reason: r.reason as StockReason,
    note: (r.note as string | null) ?? null, created_at: String(r.created_at),
    order_no: (r.order as { order_no?: string } | null)?.order_no ?? null, cqid: (r.employee as { cqid?: string } | null)?.cqid ?? null,
  })) }
}
