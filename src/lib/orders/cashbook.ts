import 'server-only'

/**
 * A payment on a shop order, into the Cash Book and the brand's P&L.
 *
 * Recording money on an order (the advance when it is added, or "Payment
 * received" later) also writes one Cash Book receipt and tags it to the
 * brand's unit (Memoura), so the Profit & Loss report counts it as that
 * unit's income without anyone allocating it by hand.
 *
 * The receipt names the order number only, never the buyer: Cash Book rows
 * are read by more people than Orders, and buyers' names are personal data.
 *
 * Like an invoice payment, it carries no `created_by`: that column marks
 * hand-typed Cash Book rows for the per-entry ownership basis.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { cashbookLockError } from '@/lib/cashbook/lock'
import { retryWithoutMissingColumns, withoutKeys } from '@/lib/finance/classify'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, any, any>

export interface OrderReceipt {
  orderId: string
  orderNo: string
  brandId: string | null
  amount: number
  /** YYYY-MM-DD */
  date: string
  /** Where the money went (UPI bank, cash in hand…). */
  bankAccountId: string | null
  /** Who recorded it: goes on the unit tag, not on the entry. */
  employeeId: string | null
}

/** The brand's unit in Departments & Brands: same slug, else same name. */
async function unitForBrand(admin: Admin, brandId: string | null): Promise<string | null> {
  let slug = 'memoura'
  let name: string | null = null
  if (brandId) {
    const { data } = await admin.from('brands').select('slug, name').eq('id', brandId).maybeSingle()
    if (data) { slug = (data.slug as string) ?? slug; name = (data.name as string) ?? null }
  }
  const { data: units, error } = await admin.from('business_units').select('id, slug, name, is_active')
  if (error || !units) return null
  const live = (units as { id: string; slug: string | null; name: string | null; is_active: boolean | null }[]).filter(u => u.is_active !== false)
  const bySlug = live.find(u => u.slug === slug)
  if (bySlug) return bySlug.id
  const byName = name ? live.find(u => (u.name ?? '').trim().toLowerCase() === name!.trim().toLowerCase()) : null
  return byName?.id ?? null
}

async function shopSalesCategory(admin: Admin): Promise<string | null> {
  const { data } = await admin.from('cashbook_categories').select('id, name, type, is_active')
  const cats = (data ?? []) as { id: string; name: string; type: string | null; is_active: boolean | null }[]
  const pick = (n: string) => cats.find(c => c.name.trim().toLowerCase() === n && c.is_active !== false && c.type !== 'outflow')
  return (pick('shop sales') ?? pick('other income'))?.id ?? null
}

/** Refuses a locked month before anything is written. */
export async function orderReceiptBlocked(admin: Admin, date: string): Promise<string | null> {
  return cashbookLockError(admin, [date])
}

/**
 * Writes the receipt and its unit tag. Never throws. Returns a warning to
 * show when the order's payment is saved but the Cash Book side is not.
 */
export async function writeOrderReceipt(admin: Admin, r: OrderReceipt): Promise<{ entryId: string | null; warning?: string }> {
  try {
    const [categoryId, unitId] = await Promise.all([shopSalesCategory(admin), unitForBrand(admin, r.brandId)])
    const row = {
      type: 'inflow',
      category_id: categoryId,
      bank_account_id: r.bankAccountId,
      amount: r.amount,
      currency: 'INR',
      amount_inr: r.amount,
      exchange_rate: 1,
      rate_source: 'manual',
      rate_date: r.date,
      entry_date: r.date,
      description: `Shop order payment — ${r.orderNo}`,
      reference: r.orderNo,
      brand_id: r.brandId,
      scope: 'company',
      shop_order_id: r.orderId,
    }
    const { data, error } = await retryWithoutMissingColumns(omit =>
      admin.from('cashbook_entries').insert(withoutKeys(row, omit)).select('id').single())
    if (error || !data) {
      console.error('[orders] cash book receipt failed:', error)
      return {
        entryId: null,
        warning: `The payment is saved on ${r.orderNo}, but it was not added to the Cash Book${error?.message ? ` (${error.message})` : ''}. Add it in the Cash Book by hand.`,
      }
    }
    const entryId = (data as { id: string }).id
    if (!unitId) {
      return { entryId, warning: `Added to the Cash Book, but no Memoura unit was found for the P&L. Tag it on Departments & Brands → Allocate.` }
    }
    const { error: tagErr } = await admin.from('business_unit_entries')
      .upsert({ entry_id: entryId, unit_id: unitId, is_general: false, is_excluded: false, created_by: r.employeeId }, { onConflict: 'entry_id' })
    if (tagErr) {
      console.error('[orders] unit tag failed:', tagErr)
      return { entryId, warning: `Added to the Cash Book, but not tagged to the brand for the P&L. Tag it on Departments & Brands → Allocate.` }
    }
    return { entryId }
  } catch (e) {
    console.error('[orders] cash book receipt threw:', e)
    return { entryId: null, warning: `The payment is saved on ${r.orderNo}, but it was not added to the Cash Book. Add it there by hand.` }
  }
}
