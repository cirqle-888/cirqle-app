/**
 * Shop customers: the people behind Memoura's orders, one row each.
 *
 * Pure and shared by the server page and the Orders screen. A customer is
 * worked out from their orders (matched by phone number, else by name), so
 * the list is right even before anything is saved about them. What the team
 * saves on top (birthday, anniversary, a note) lives in `shop_customers`,
 * keyed by the same phone key.
 *
 * Buyers are not clients: no agreements, packages or invoices, just orders.
 */

import { round2 } from '@/lib/calculations/currency'
import { balanceDue, isOpen, type ShopOrder } from './orders'

/** What the team saved about a buyer (shop_customers row). */
export interface SavedCustomer {
  id: string
  phone_key: string
  name: string | null
  birthday: string | null     // YYYY-MM-DD; only month and day are used
  anniversary: string | null  // YYYY-MM-DD; only month and day are used
  notes: string | null
}

export type OccasionKind = 'birthday' | 'anniversary' | 'last_order'

export interface Occasion {
  kind: OccasionKind
  /** The next date it falls on, YYYY-MM-DD. */
  on: string
  /** Whole days from today (0 = today). */
  inDays: number
}

export interface ShopCustomer {
  /** Phone key, or "name:<name>" when the buyer gave no usable phone. */
  key: string
  phoneKey: string | null
  name: string
  phone: string | null
  city: string | null
  orders: number
  openOrders: number
  /** Money received from this buyer, all orders (cancelled ones too: that money came in). */
  paid: number
  /** Value of every order that was not cancelled. */
  value: number
  balance: number
  firstOrderAt: string
  lastOrderAt: string
  orderIds: string[]
  saved: SavedCustomer | null
  /** The soonest coming occasion in the next year, if any date is known. */
  next: Occasion | null
}

export const OCCASION_LABEL: Record<OccasionKind, string> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  last_order: 'Ordered for this date last year',
}

/**
 * The same person typed two ways ("+91 98470 12345", "098470-12345") gives one
 * key: the last 10 digits. Fewer than 7 digits is not a phone number.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  const d = (phone ?? '').replace(/\D/g, '')
  if (d.length < 7) return null
  return d.slice(-10)
}

const nameKey = (name: string) => 'name:' + name.trim().toLowerCase().replace(/\s+/g, ' ')

const money = round2

const isoDay = (v: unknown): string | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null

/** The next time a yearly date (only its month and day count) comes round, on or after today. */
export function nextYearly(date: string | null | undefined, today: string): Occasion['on'] | null {
  const d = isoDay(date)
  const t = isoDay(today)
  if (!d || !t) return null
  const [, m, day] = d.split('-').map(Number)
  const [ty, tm, td] = t.split('-').map(Number)
  const fits = (y: number) => {
    // 29 Feb falls on 28 Feb in a year without one.
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`
  }
  const thisYear = fits(ty)
  const todayStr = `${ty}-${String(tm).padStart(2, '0')}-${String(td).padStart(2, '0')}`
  return thisYear >= todayStr ? thisYear : fits(ty + 1)
}

export function daysBetween(from: string, to: string): number {
  const [ay, am, ad] = from.split('-').map(Number)
  const [by, bm, bd] = to.split('-').map(Number)
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000)
}

/**
 * The soonest coming occasion: a saved birthday or anniversary, else the date
 * a past order was needed by (people gift for the same day every year). An
 * order's date counts only once it has passed, so this year's order is not
 * "coming round" again.
 */
export function nextOccasion(
  saved: Pick<SavedCustomer, 'birthday' | 'anniversary'> | null,
  pastNeededBy: readonly (string | null)[],
  today: string,
): Occasion | null {
  const found: Occasion[] = []
  const push = (kind: OccasionKind, date: string | null | undefined) => {
    const on = nextYearly(date, today)
    if (on) found.push({ kind, on, inDays: daysBetween(today, on) })
  }
  push('birthday', saved?.birthday)
  push('anniversary', saved?.anniversary)
  if (!saved?.birthday && !saved?.anniversary) {
    for (const d of pastNeededBy) {
      const day = isoDay(d)
      if (day && day < today) push('last_order', day)
    }
  }
  found.sort((a, b) => a.inDays - b.inDays || a.kind.localeCompare(b.kind))
  return found[0] ?? null
}

/** The last part of an address is usually the town. */
function cityOf(deliverTo: string | null): string | null {
  const parts = (deliverTo ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return parts.length ? parts[parts.length - 1].slice(0, 40) : null
}

/**
 * One row per buyer, most recent buyer first. `today` is YYYY-MM-DD in India.
 * Orders are matched by phone key first; a buyer with no phone is matched by
 * name, so two orders typed with and without a phone stay two rows (safer
 * than merging two different people called "Anu").
 */
export function groupCustomers(
  orders: readonly ShopOrder[],
  saved: readonly SavedCustomer[],
  today: string,
): ShopCustomer[] {
  const savedByKey = new Map(saved.map(s => [s.phone_key, s]))
  const groups = new Map<string, ShopOrder[]>()
  for (const o of orders) {
    const pk = phoneKey(o.customer_phone)
    const key = pk ?? nameKey(o.customer_name || 'Unknown')
    const list = groups.get(key)
    if (list) list.push(o)
    else groups.set(key, [o])
  }

  const out: ShopCustomer[] = []
  for (const [key, list] of groups) {
    const byNewest = [...list].sort((a, b) => b.created_at.localeCompare(a.created_at))
    const latest = byNewest[0]
    const pk = key.startsWith('name:') ? null : key
    const s = pk ? savedByKey.get(pk) ?? null : null
    const live = list.filter(o => o.status !== 'cancelled')
    out.push({
      key,
      phoneKey: pk,
      name: s?.name?.trim() || latest.customer_name,
      phone: byNewest.find(o => o.customer_phone)?.customer_phone ?? null,
      city: cityOf(byNewest.find(o => o.deliver_to)?.deliver_to ?? null),
      orders: live.length,
      openOrders: list.filter(o => isOpen(o.status)).length,
      paid: money(list.reduce((t, o) => t + (Number(o.amount_paid) || 0), 0)),
      value: money(live.reduce((t, o) => t + (Number(o.total) || 0), 0)),
      balance: money(list.reduce((t, o) => t + balanceDue(o), 0)),
      firstOrderAt: byNewest[byNewest.length - 1].created_at,
      lastOrderAt: latest.created_at,
      orderIds: byNewest.map(o => o.id),
      saved: s,
      next: nextOccasion(s, live.map(o => o.needed_by), today),
    })
  }
  return out.sort((a, b) => b.lastOrderAt.localeCompare(a.lastOrderAt))
}

/** Buyers whose next occasion is within `days` days, soonest first. */
export function comingUp(customers: readonly ShopCustomer[], days = 30): ShopCustomer[] {
  return customers
    .filter(c => c.next && c.next.inDays <= days)
    .sort((a, b) => a.next!.inDays - b.next!.inDays)
}

/** The WhatsApp note sent ahead of an occasion. Plain, short, no price. */
export function reminderMessage(c: Pick<ShopCustomer, 'name' | 'next'>, brandName = 'Memoura'): string {
  const first = c.name.trim().split(/\s+/)[0] || 'there'
  const when = c.next ? new Date(c.next.on + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'long' }) : ''
  const what =
    c.next?.kind === 'birthday' ? `a birthday coming up on ${when}` :
    c.next?.kind === 'anniversary' ? `an anniversary coming up on ${when}` :
    c.next?.kind === 'last_order' ? `a special day coming up on ${when}, the day you gifted for last year` :
    'a special day coming up'
  return `Hi ${first}, this is ${brandName}. You have ${what}. Shall we make a personalised gift for it? Reply here and we will send you ideas.`
}

/** A saved date from the form: YYYY-MM-DD or nothing. */
export function cleanDate(v: unknown): string | null {
  return isoDay(v)
}
