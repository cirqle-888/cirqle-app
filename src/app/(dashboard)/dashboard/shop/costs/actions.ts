'use server'

/**
 * Hamper costing server actions — the write path for /dashboard/shop/costs.
 * Same pattern as the Shop actions: guard, clean again, write, revalidate.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireShop } from '@/lib/shop/access'
import { revalidatePath } from 'next/cache'
import { SHOP_KEY, slugify } from '@/lib/shop/catalogue'
import { cleanCosting, type Costing } from '@/lib/shop/costing'

const REVALIDATE = '/dashboard/shop/costs'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

/** What the form sends: numbers may still be typed text. Cleaned here. */
export interface CostingInput {
  id: string | null
  /** The updated_at the form was opened with, so two people cannot overwrite each other. */
  updatedAt: string | null
  name: string
  note: string
  waste_pct: string
  plans: unknown[]
  items: unknown[]
  addons: unknown[]
}

/** Add a hamper (no id) or change one (with id). */
export async function saveCosting(input: CostingInput): Promise<ActionResult<Costing>> {
  const guard = await requireShop()
  if (!guard.ok) return { ok: false, error: guard.error }

  const c = cleanCosting({ ...input })
  if (!c.name) return { ok: false, error: 'Give the hamper a name.' }
  if (c.plans.length === 0) return { ok: false, error: 'Add at least one plan.' }
  if (c.plans.some(p => p.price <= 0)) return { ok: false, error: 'Every plan needs a price above zero.' }
  if (c.addons.some(a => a.price <= 0)) return { ok: false, error: 'Every optional item needs a price above zero.' }

  const row = { name: c.name, note: c.note, waste_pct: c.waste_pct, plans: c.plans, items: c.items, addons: c.addons }
  const admin = createAdminClient()

  if (input.id) {
    let q = admin.from('shop_costings').update(row).eq('id', input.id).eq('shop', SHOP_KEY).is('deleted_at', null)
    if (input.updatedAt) q = q.eq('updated_at', input.updatedAt)
    const { data, error } = await q.select('*').maybeSingle()
    if (error) return { ok: false, error: error.message }
    if (!data) return { ok: false, error: 'Someone else changed or deleted this hamper. Refresh the page and try again.' }
    revalidatePath(REVALIDATE)
    return { ok: true, data: cleanCosting(data as Record<string, unknown>) }
  }

  const { data: taken, error: readErr } = await admin.from('shop_costings').select('slug, sort').eq('shop', SHOP_KEY)
  if (readErr) return { ok: false, error: readErr.message }
  const used = new Set((taken ?? []).map(r => String(r.slug)))
  const base = slugify(c.name) || 'hamper'
  let slug = base
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`
  const lastSort = Math.max(0, ...(taken ?? []).map(r => Number(r.sort) || 0))

  const { data, error } = await admin.from('shop_costings')
    .insert({ ...row, shop: SHOP_KEY, slug, sort: lastSort + 10 }).select('*').single()
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true, data: cleanCosting(data as Record<string, unknown>) }
}

/** Take a hamper off the page. The row is kept. */
export async function deleteCosting(id: string): Promise<ActionResult> {
  const guard = await requireShop()
  if (!guard.ok) return { ok: false, error: guard.error }
  const { error } = await createAdminClient().from('shop_costings')
    .update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('shop', SHOP_KEY)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}
