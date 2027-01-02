'use server'

/**
 * The checklist and stock side of an order. Same pattern as actions.ts.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requireShop } from '@/lib/shop/access'
import { revalidatePath } from 'next/cache'
import { cleanExtras, cleanItems, cleanTask, type OrderTask } from '@/lib/orders/orders'
import { buildChecklist } from '@/lib/orders/kits'
import { chatThreadHref, orderChannel, orderChatText } from '@/lib/orders/chat'
import { ensureShopChannel } from '@/lib/orders/chat-channels'
import { sendMessage } from '../chat/actions'
import { takeOrderStock } from '@/lib/orders/take-stock'

const REVALIDATE = '/dashboard/orders'
const TASK_COLS = '*, employee:employees(cqid)'
const MAX_LINE = 300

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Make the checklist of an order that has none. */
export async function makeChecklist(orderId: string): Promise<ActionResult<OrderTask[]>> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const [order, have] = await Promise.all([
    admin.from('shop_orders').select('items, extras, occasion_note').eq('id', orderId).is('deleted_at', null).maybeSingle(),
    admin.from('shop_order_tasks').select('id').eq('order_id', orderId).limit(1),
  ])
  if (order.error || have.error) return { ok: false, error: (order.error ?? have.error)!.message }
  if (!order.data) return { ok: false, error: 'Order not found.' }
  if (have.data?.length) return { ok: false, error: 'This order already has a checklist. Refresh the page.' }
  const steps = buildChecklist({ items: cleanItems(order.data.items), extras: cleanExtras(order.data.extras), occasion_note: order.data.occasion_note as string | null })
  const { data, error } = await admin.from('shop_order_tasks')
    .insert(steps.map((s, i) => ({ order_id: orderId, section: s.section, title: s.title, lines: s.lines ? Array(s.lines).fill('') : null, sort: (i + 1) * 10 })))
    .select(TASK_COLS)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  // The inserted rows come back in no promised order.
  return { ok: true, data: (data as Record<string, unknown>[]).map(cleanTask).sort((x, y) => x.sort - y.sort) }
}

export async function setTaskDone(orderId: string, id: string, done: boolean): Promise<ActionResult<OrderTask>> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const on = done === true
  const { data, error } = await createAdminClient().from('shop_order_tasks')
    .update({ done: on, done_at: on ? new Date().toISOString() : null, done_by: on ? guard.employeeId || null : null })
    .eq('id', id).eq('order_id', orderId).select(TASK_COLS).maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: 'This step no longer exists.' }
  revalidatePath(REVALIDATE)
  return { ok: true, data: cleanTask(data as Record<string, unknown>) }
}

/** Save the texts of a step. `updatedAt` is what the form was opened with, so two people cannot overwrite each other. */
export async function saveTaskLines(orderId: string, id: string, lines: string[], updatedAt: string): Promise<ActionResult<OrderTask>> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 60) return { ok: false, error: 'Could not read the notes.' }
  const { data, error } = await createAdminClient().from('shop_order_tasks')
    .update({ lines: lines.map(l => clean(l, MAX_LINE)) })
    .eq('id', id).eq('order_id', orderId).eq('updated_at', updatedAt).not('lines', 'is', null).select(TASK_COLS).maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: 'Someone else changed these notes. Copy yours, refresh the page and try again.' }
  revalidatePath(REVALIDATE)
  return { ok: true, data: cleanTask(data as Record<string, unknown>) }
}

export async function addTask(orderId: string, section: string, title: string): Promise<ActionResult<OrderTask>> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const t = clean(title, 160)
  if (!t) return { ok: false, error: 'Write what has to be done.' }
  const admin = createAdminClient()
  const { data: last, error: readErr } = await admin.from('shop_order_tasks').select('sort').eq('order_id', orderId).order('sort', { ascending: false }).limit(1)
  if (readErr) return { ok: false, error: readErr.message }
  const { data, error } = await admin.from('shop_order_tasks')
    .insert({ order_id: orderId, section: clean(section, 80) || 'Also to do', title: t, sort: (Number(last?.[0]?.sort) || 0) + 10 })
    .select(TASK_COLS).single()
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true, data: cleanTask(data as Record<string, unknown>) }
}

export async function deleteTask(orderId: string, id: string): Promise<ActionResult> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const { error } = await createAdminClient().from('shop_order_tasks').delete().eq('id', id).eq('order_id', orderId)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/** Take this order's boxes, ribbons and items out of stock. */
export async function takeStock(orderId: string): Promise<ActionResult<{ stock_taken_at: string }>> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const res = await takeOrderStock(createAdminClient(), orderId, guard.employeeId || null)
  if (!res.ok) return { ok: false, error: res.error }
  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/orders/stock')
  return { ok: true, data: { stock_taken_at: new Date().toISOString() } }
}

/** Put back what this order took, when it was cancelled or taken by mistake. */
export async function returnStock(orderId: string): Promise<ActionResult> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const { data, error } = await createAdminClient().rpc('shop_order_return_stock', { p_order: orderId, p_by: guard.employeeId || null })
  if (error) return { ok: false, error: error.message }
  if (data !== true) return { ok: false, error: 'Nothing was taken for this order.' }
  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/orders/stock')
  return { ok: true }
}

/** The order's own chat thread: opened, or started in the right channel when it has none. */
export async function openOrderChat(orderId: string): Promise<ActionResult<{ href: string; chat_message_id: string }>> {
  const guard = await requireShop(orderId)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { data: o, error } = await admin.from('shop_orders').select('order_no, customer_name, items, needed_by, occasion_note, chat_message_id').eq('id', orderId).is('deleted_at', null).maybeSingle()
  if (error || !o) return { ok: false, error: error?.message ?? 'Order not found.' }

  if (o.chat_message_id) {
    const { data: m } = await admin.from('messages').select('id, conversation_id, deleted_at').eq('id', o.chat_message_id).maybeSingle()
    if (m && !m.deleted_at) return { ok: true, data: { href: chatThreadHref(m.conversation_id as string, m.id as string), chat_message_id: m.id as string } }
  }
  const items = cleanItems(o.items)
  const channel = await ensureShopChannel(admin, orderChannel(items), guard.employeeId)
  if (!channel.ok) return { ok: false, error: channel.error }
  // Sent like any other message, so the team is told about a new order in the usual way.
  const sent = await sendMessage(channel.id, orderChatText({ order_no: o.order_no as string, customer_name: o.customer_name as string, items, needed_by: o.needed_by as string | null, occasion_note: o.occasion_note as string | null }))
  if (!sent.ok) return { ok: false, error: sent.error }
  const { error: saveErr } = await admin.from('shop_orders').update({ chat_message_id: sent.data.id }).eq('id', orderId)
  if (saveErr) return { ok: false, error: saveErr.message }
  revalidatePath(REVALIDATE)
  return { ok: true, data: { href: chatThreadHref(channel.id, sent.data.id), chat_message_id: sent.data.id } }
}
