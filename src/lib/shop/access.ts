import 'server-only'

/**
 * Who may use the shop pages (Orders, Shop settings and everything under
 * them) — server-only.
 *
 * The permissions (orders.view / orders.manage) decide first. On top of that,
 * someone on a unit's team (lib/units) is held to their unit: the shop is
 * Memoura's, so a team member of any other unit never gets in, and a Memoura
 * team member sees and changes Memoura's own orders only. Admins and people
 * on no unit's team (the office) are not narrowed.
 *
 * Every shop page calls shopAccess(), every shop write calls requireShop():
 * an action can be called with any id, so the page's check is not enough.
 * A read that fails throws or refuses — never "let them in".
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { hasPermission, requirePermission, type CurrentUser } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { unitsOfEmployee } from '@/lib/units/membership'
import { SHOP_KEY } from './catalogue'

type Admin = ReturnType<typeof createAdminClient>

export interface ShopAccess {
  canView: boolean
  canManage: boolean
  /** Set when the person is held to this brand's rows. null = not narrowed. */
  onlyBrandId: string | null
}

const CLOSED: ShopAccess = { canView: false, canManage: false, onlyBrandId: null }

/** false = their unit does not run the shop; null = not on a unit's team; else the shop's brand. */
async function unitShopBrand(admin: Admin, me: Pick<CurrentUser, 'isAdmin' | 'employeeId'>): Promise<string | null | false> {
  if (me.isAdmin) return null
  if (!me.employeeId) return false
  const units = await unitsOfEmployee(admin, me.employeeId)
  if (!units.length) return null
  // Staff (own work only) get no shop: it lists every buyer.
  const categoryIds = [...new Set(units.filter(u => u.role !== 'staff').flatMap(u => u.categoryIds))]
  if (!categoryIds.length) return false
  const { data: brand, error } = await admin.from('brands').select('id').eq('slug', SHOP_KEY).maybeSingle()
  if (error) throw new Error(`Could not read the shop's brand: ${error.message}`)
  const brandId = (brand as { id?: string } | null)?.id
  if (!brandId) return false
  const { data: cats, error: catErr } = await admin.from('service_categories')
    .select('id').in('id', categoryIds).eq('brand_id', brandId).limit(1)
  if (catErr) throw new Error(`Could not read the unit's departments: ${catErr.message}`)
  return cats?.length ? brandId : false
}

/** For pages. */
export async function shopAccess(admin: Admin, me: CurrentUser | null): Promise<ShopAccess> {
  if (!me || !(me.isAdmin || hasPermission(me, PERMS.ORDERS_VIEW))) return CLOSED
  const brand = await unitShopBrand(admin, me)
  if (brand === false) return CLOSED
  return { canView: true, canManage: me.isAdmin || hasPermission(me, PERMS.ORDERS_MANAGE), onlyBrandId: brand }
}

export type ShopGuard =
  | { ok: true; employeeId: string | null; onlyBrandId: string | null }
  | { ok: false; error: string }

/**
 * For write actions: orders.manage, plus the unit check. Pass the order's id
 * when the action changes one, so a narrowed person can only change an order
 * of their own brand.
 */
export async function requireShop(orderId?: string): Promise<ShopGuard> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error ?? 'Not allowed.' }
  const employeeId = guard.employeeId ?? null
  try {
    const admin = createAdminClient()
    const brand = await unitShopBrand(admin, { isAdmin: guard.isAdmin === true, employeeId: employeeId ?? '' })
    if (brand === false) return { ok: false, error: 'The shop belongs to another team.' }
    if (brand && orderId !== undefined) {
      const { data, error } = await admin.from('shop_orders').select('id').eq('id', orderId).eq('brand_id', brand).maybeSingle()
      if (error) return { ok: false, error: error.message }
      if (!data) return { ok: false, error: 'Order not found.' }
    }
    return { ok: true, employeeId, onlyBrandId: brand }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not check your access.' }
  }
}
