'use server'

/**
 * Shop order server actions — the write path for /dashboard/orders.
 *
 * House pattern: requirePermission → guard.ok → createAdminClient → mutation →
 * revalidatePath → { ok, error?, data? }. `shop_orders` is server-only, so the
 * browser can change an order through these and nothing else.
 *
 * Totals are always recomputed here from the lines; a total sent by the
 * browser is never trusted.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { revalidatePath } from 'next/cache'
import {
  ORDER_SOURCES, ORDER_STATUSES, cleanExtras, cleanItems, orderTotals, toShopOrder,
  type OrderSource, type OrderStatus, type ShopOrder,
} from '@/lib/orders/orders'
import { takeOrderStock } from '@/lib/orders/take-stock'
import { makeChecklist, openOrderChat } from './checklist-actions'
import { cleanDate, phoneKey } from '@/lib/orders/customers'
import { orderReceiptBlocked, writeOrderReceipt } from '@/lib/orders/cashbook'
import { todayISO } from '@/lib/utils/local-date'

const REVALIDATE = '/dashboard/orders'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T; warning?: string }

/** Where and when money on an order came in, for its Cash Book receipt. */
export interface PaymentInput {
  /** YYYY-MM-DD; today in India when left out. */
  date?: string | null
  /** Bank account or cash account it went into. */
  bankAccountId?: string | null
}

type Admin = ReturnType<typeof createAdminClient>

/** The receipt's date and account, checked: no future date, a real live account. */
async function paymentDetails(admin: Admin, p: PaymentInput | undefined): Promise<{ date: string; bankAccountId: string | null } | { error: string }> {
  const today = todayISO()
  const date = day(p?.date) ?? today
  if (date > today) return { error: 'The payment date cannot be in the future.' }
  let bankAccountId: string | null = null
  if (p?.bankAccountId) {
    const { data } = await admin.from('bank_accounts').select('id, is_active').eq('id', p.bankAccountId).maybeSingle()
    if (!data || (data as { is_active?: boolean }).is_active === false) return { error: 'Pick the account the money went into again.' }
    bankAccountId = (data as { id: string }).id
  }
  const locked = await orderReceiptBlocked(admin, date)
  if (locked) return { error: locked }
  return { date, bankAccountId }
}

const text = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s ? s.slice(0, max) : null
}
const amount = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
}
const day = (v: unknown): string | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null

export interface OrderInput {
  brandId?: string | null
  customerName: string
  customerPhone?: string | null
  deliverTo?: string | null
  pincode?: string | null
  items: unknown
  extras?: unknown
  deliveryCharge?: number | string | null
  amountPaid?: number | string | null
  neededBy?: string | null
  occasionNote?: string | null
  source?: OrderSource
  notes?: string | null
}

function orderColumns(input: OrderInput) {
  const items = cleanItems(input.items)
  const extras = cleanExtras(input.extras)
  const t = orderTotals(items, extras, input.deliveryCharge)
  return {
    items,
    row: {
      customer_name: text(input.customerName, 120),
      customer_phone: text(input.customerPhone, 30),
      deliver_to: text(input.deliverTo, 400),
      pincode: text(input.pincode, 12),
      items,
      extras,
      items_total: t.itemsTotal,
      extras_total: t.extrasTotal,
      delivery_charge: t.delivery,
      total: t.total,
      needed_by: day(input.neededBy),
      occasion_note: text(input.occasionNote, 500),
      notes: text(input.notes, 2000),
    },
  }
}

export async function createOrder(input: OrderInput, payment?: PaymentInput): Promise<ActionResult<ShopOrder>> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }

  const { items, row } = orderColumns(input)
  if (!row.customer_name) return { ok: false, error: 'Add the customer’s name.' }
  if (!items.length) return { ok: false, error: 'Add at least one gift.' }
  const paid = amount(input.amountPaid)
  // Same rule as addOrderPayment: never more paid than the order is worth.
  if (paid > row.total) return { ok: false, error: 'The advance is more than the order total.' }
  const source: OrderSource =
    input.source && (ORDER_SOURCES as readonly string[]).includes(input.source) ? input.source : 'manual'

  const admin = createAdminClient()
  // Checked before the order is written, so a locked month leaves nothing behind.
  const pay = paid > 0 ? await paymentDetails(admin, payment) : null
  if (pay && 'error' in pay) return { ok: false, error: pay.error }
  const { data, error } = await admin
    .from('shop_orders')
    .insert({
      ...row,
      brand_id: input.brandId || null,
      source,
      amount_paid: paid,
      status: paid > 0 ? 'advance_paid' : 'new',
      created_by: guard.employeeId ?? null,
    })
    .select('*')
    .single()
  if (error || !data) return { ok: false, error: error?.message || 'Could not save the order.' }
  let warning: string | undefined
  if (pay) {
    const r = await writeOrderReceipt(admin, {
      orderId: data.id as string, orderNo: data.order_no as string, brandId: input.brandId || null,
      amount: paid, date: pay.date, bankAccountId: pay.bankAccountId, employeeId: guard.employeeId ?? null,
    })
    warning = r.warning
    revalidatePath('/dashboard/cashbook')
  }
  // The order is saved either way: without its checklist or chat thread the screen offers to make one.
  const [list, chat] = await Promise.all([
    makeChecklist(data.id as string).catch(() => null), openOrderChat(data.id as string).catch(() => null),
  ])
  revalidatePath(REVALIDATE)
  return { ok: true, warning, data: { ...toShopOrder(data as Record<string, unknown>), tasks: list?.data ?? [], chat_message_id: chat?.data?.chat_message_id ?? null } }
}

export async function updateOrder(id: string, input: OrderInput): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!id) return { ok: false, error: 'Order not found.' }

  const { items, row } = orderColumns(input)
  if (!row.customer_name) return { ok: false, error: 'Add the customer’s name.' }
  if (!items.length) return { ok: false, error: 'Add at least one gift.' }

  const admin = createAdminClient()
  const { data: cur, error: readErr } = await admin
    .from('shop_orders').select('amount_paid').eq('id', id).is('deleted_at', null).maybeSingle()
  if (readErr || !cur) return { ok: false, error: readErr?.message || 'Order not found.' }
  // Lowering the total below what was already paid would hide a refund owed.
  if (Number(cur.amount_paid ?? 0) > row.total) {
    return { ok: false, error: 'The new total is less than what has already been paid.' }
  }
  const { error } = await admin.from('shop_orders').update(row).eq('id', id).is('deleted_at', null)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

export async function setOrderStatus(
  id: string,
  status: OrderStatus,
): Promise<ActionResult<{ shipped_at: string | null; delivered_at: string | null; stock_taken_at?: string }>> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!(ORDER_STATUSES as readonly string[]).includes(status)) return { ok: false, error: 'Unknown status.' }

  const admin = createAdminClient()
  const { data: cur, error: readErr } = await admin
    .from('shop_orders').select('shipped_at, delivered_at').eq('id', id).is('deleted_at', null).maybeSingle()
  if (readErr || !cur) return { ok: false, error: readErr?.message || 'Order not found.' }

  // The first time it ships / arrives is the date we keep.
  const now = new Date().toISOString()
  const shipped_at = (cur.shipped_at as string | null) ?? (status === 'shipped' || status === 'delivered' ? now : null)
  const delivered_at = (cur.delivered_at as string | null) ?? (status === 'delivered' ? now : null)

  const { error } = await admin.from('shop_orders').update({ status, shipped_at, delivered_at }).eq('id', id)
  if (error) return { ok: false, error: error.message }
  // A gift that has left the house has left the stock. Does nothing when it was already taken.
  const took = status === 'shipped' || status === 'delivered' ? (await takeOrderStock(admin, id, guard.employeeId || null)).ok : false
  revalidatePath(REVALIDATE)
  return { ok: true, data: { shipped_at, delivered_at, ...(took ? { stock_taken_at: now } : {}) } }
}

/** Add a payment the buyer has made. Moves a brand-new order to "Advance paid". */
export async function addOrderPayment(
  id: string,
  received: number | string,
  payment?: PaymentInput,
): Promise<ActionResult<{ amount_paid: number; status: OrderStatus }>> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const add = amount(received)
  if (!add) return { ok: false, error: 'Enter the amount received.' }

  const admin = createAdminClient()
  const { data: cur, error: readErr } = await admin
    .from('shop_orders').select('amount_paid, total, status, order_no, brand_id').eq('id', id).is('deleted_at', null).maybeSingle()
  if (readErr || !cur) return { ok: false, error: readErr?.message || 'Order not found.' }

  const paid = Math.round((Number(cur.amount_paid) + add) * 100) / 100
  if (paid > Number(cur.total)) return { ok: false, error: 'That is more than the order total. Check the amount.' }
  const status = (cur.status === 'new' ? 'advance_paid' : cur.status) as OrderStatus
  const pay = await paymentDetails(admin, payment)
  if ('error' in pay) return { ok: false, error: pay.error }

  // Only if the stored amount is still what was read: two people pressing Add
  // at once must not lose one payment (or write two receipts for one).
  const { data: upd, error } = await admin.from('shop_orders').update({ amount_paid: paid, status })
    .eq('id', id).eq('amount_paid', cur.amount_paid).select('id')
  if (error) return { ok: false, error: error.message }
  if (!upd?.length) return { ok: false, error: 'This order changed while you were on it. Close it, open it again and add the payment.' }

  const r = await writeOrderReceipt(admin, {
    orderId: id, orderNo: cur.order_no as string, brandId: (cur.brand_id as string | null) ?? null,
    amount: add, date: pay.date, bankAccountId: pay.bankAccountId, employeeId: guard.employeeId ?? null,
  })
  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/cashbook')
  return { ok: true, warning: r.warning, data: { amount_paid: paid, status } }
}

export async function setOrderDispatch(
  id: string,
  input: { courier?: string | null; tracking?: string | null; notes?: string | null },
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin
    .from('shop_orders')
    .update({ courier: text(input.courier, 80), tracking: text(input.tracking, 120), notes: text(input.notes, 2000) })
    .eq('id', id).is('deleted_at', null)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/** Soft delete: the row stays for the books, the screen stops showing it. */
export async function deleteOrder(id: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('shop_orders').update({ deleted_at: new Date().toISOString() }).eq('id', id)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

export interface CustomerInput {
  brandId?: string | null
  phone: string
  name?: string | null
  birthday?: string | null
  anniversary?: string | null
  notes?: string | null
}

/**
 * Save a buyer's birthday, anniversary and note. Keyed by brand + phone, so it
 * needs a phone number; the customer list itself comes from their orders.
 */
export async function saveCustomer(input: CustomerInput): Promise<ActionResult<{ id: string }>> {
  const guard = await requirePermission(PERMS.ORDERS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const key = phoneKey(input.phone)
  if (!key) return { ok: false, error: 'This customer has no phone number, so their details cannot be saved. Add a phone on their order first.' }

  const admin = createAdminClient()
  const row = {
    brand_id: input.brandId || null,
    phone_key: key,
    name: text(input.name, 120),
    birthday: cleanDate(input.birthday),
    anniversary: cleanDate(input.anniversary),
    notes: text(input.notes, 1000),
  }
  let q = admin.from('shop_customers').select('id').eq('phone_key', key)
  q = row.brand_id ? q.eq('brand_id', row.brand_id) : q.is('brand_id', null)
  const { data: cur, error: readErr } = await q.maybeSingle()
  if (readErr) {
    return { ok: false, error: /shop_customers/.test(readErr.message) ? 'Customer details are not switched on yet. Ask the admin to run the shop customers migration.' : readErr.message }
  }
  const res = cur
    ? await admin.from('shop_customers').update(row).eq('id', (cur as { id: string }).id).select('id').single()
    : await admin.from('shop_customers').insert({ ...row, created_by: guard.employeeId ?? null }).select('id').single()
  if (res.error || !res.data) return { ok: false, error: res.error?.message || 'Could not save.' }
  revalidatePath(REVALIDATE)
  return { ok: true, data: { id: (res.data as { id: string }).id } }
}
