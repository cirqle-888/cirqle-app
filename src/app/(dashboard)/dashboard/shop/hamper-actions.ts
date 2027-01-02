'use server'

/** The website's hamper choices — the write path of the Hampers tab in Shop Settings. */

import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { revalidatePath } from 'next/cache'
import { SHOP_KEY } from '@/lib/shop/catalogue'
import { cleanOption, optionId, type HamperOption } from '@/lib/shop/hamper-options'
import { loadShopStock } from '@/lib/shop/load-stock'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

export interface HamperOptionInput { kind: string; kit?: string; ref: string; mode: string; name?: string | null; hex?: string | null; box?: string | null; ribbon?: string | null; prices?: number[] | null }

/** Save one choice. Answers with every choice, because one colour can change a theme too. */
export async function saveHamperOption(input: HamperOptionInput): Promise<ActionResult<HamperOption[]>> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const now = await loadShopStock(admin)
  if (!now) return { ok: false, error: 'The stock tables are not set up yet.' }

  const isNew = input.ref === ''
  if (isNew && !['box', 'ribbon', 'theme'].includes(input.kind)) return { ok: false, error: 'Only a colour or a theme can be added here.' }
  const row = cleanOption({ ...input, ref: isNew ? optionId(input.name ?? '') : input.ref })
  if (!row) return { ok: false, error: 'Give it a name in English letters.' }
  const have = now.options.find(o => o.kind === row.kind && o.kit === row.kit && o.ref === row.ref)
  if (isNew) {
    if (have) return { ok: false, error: `${have.name} is already in the list.` }
    if (row.kind === 'theme' ? !row.box || !row.ribbon : !row.hex) return { ok: false, error: row.kind === 'theme' ? 'Choose the box and the ribbon.' : 'Choose the colour.' }
  } else if (!have) return { ok: false, error: 'This choice no longer exists.' }
  else {
    if (row.prices && row.prices.length !== have.priceSlots) return { ok: false, error: 'Enter every price.' }
    // Name and colour belong to what was added here; the website's own are not renamed.
    row.name = have.custom ? have.name : null; row.hex = have.custom ? have.hex ?? null : null
    row.box = have.custom ? have.box ?? null : null; row.ribbon = have.custom ? have.ribbon ?? null : null
  }
  const { error } = await admin.from('shop_hamper_options').upsert({ ...row, shop: SHOP_KEY }, { onConflict: 'shop,kind,kit,ref' })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/dashboard/shop')
  const after = await loadShopStock(admin)
  return after ? { ok: true, data: after.options } : { ok: false, error: 'Saved, but could not read the list. Refresh the page.' }
}
