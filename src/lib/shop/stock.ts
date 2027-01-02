/**
 * Memoura stock (pure, no I/O): boxes, ribbons, packing and gift items.
 *
 * A stock item says which things use it, as { key: how many }, with the same
 * keys an order's contents use (see orders/kits). That one link gives the
 * three answers the screens need: what an order takes, what is left after the
 * open orders, and what the website can still offer.
 */

import { round2 } from '@/lib/calculations/currency'
import { KIT_ITEMS, PACKING_KEYS, type Colour } from '@/lib/orders/kits'

export const STOCK_GROUPS = ['Boxes', 'Ribbons', 'Packing', 'Printing', 'Gift items'] as const
export type StockGroup = (typeof STOCK_GROUPS)[number]

export interface StockItem {
  id: string
  name: string
  grp: StockGroup
  unit: string
  on_hand: number
  /** NULL = nobody has counted it yet, so on_hand means nothing. */
  counted_at: string | null
  low_at: number
  uses: Record<string, number>
  note: string | null
  sort: number
}

export type StockReason = 'bought' | 'used' | 'count' | 'order' | 'returned'
export const STOCK_REASON_LABEL: Record<StockReason, string> = {
  bought: 'Bought', used: 'Used or damaged', count: 'Counted', order: 'Taken for an order', returned: 'Put back from an order',
}

const USE_KEY = /^((box|ribbon):)?[a-z0-9]{1,30}$/
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const amount = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? round2(Math.min(n, 999_999)) : 0 }

export function cleanStock(r: Record<string, unknown>): StockItem {
  const raw = (r.uses && typeof r.uses === 'object' && !Array.isArray(r.uses) ? r.uses : {}) as Record<string, unknown>
  const uses: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw).slice(0, 60)) { const n = amount(v); if (USE_KEY.test(k) && n) uses[k] = n }
  return {
    id: String(r.id ?? ''), name: text(r.name, 80),
    grp: STOCK_GROUPS.find(g => g === r.grp) ?? 'Packing',
    unit: text(r.unit, 20) || 'pieces',
    on_hand: round2(Number(r.on_hand) || 0),
    counted_at: typeof r.counted_at === 'string' ? r.counted_at : null,
    low_at: amount(r.low_at), uses, note: text(r.note, 300) || null, sort: Number(r.sort) || 0,
  }
}

/** How much of one stock item these contents use. */
export const usedBy = (s: Pick<StockItem, 'uses'>, contents: Record<string, number>) =>
  round2(Object.entries(s.uses).reduce((t, [k, n]) => t + n * (contents[k] ?? 0), 0))

export interface StockLine { item: StockItem; qty: number }
export function orderLines(stock: readonly StockItem[], contents: Record<string, number>): StockLine[] {
  return stock.map(item => ({ item, qty: usedBy(item, contents) })).filter(l => l.qty > 0)
}

/** Add up what several orders contain. */
export function sumContents(list: readonly Record<string, number>[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of list) for (const [k, n] of Object.entries(c)) out[k] = (out[k] ?? 0) + n
  return out
}

export interface StockState { needed: number; /** Left after the open orders. */ free: number; buy: number; tone: 'uncounted' | 'short' | 'low' | 'ok' }
/** `open` = contents of the open orders whose stock has not been taken yet. */
export function stockState(s: StockItem, open: Record<string, number>): StockState {
  const needed = usedBy(s, open)
  const free = round2(s.on_hand - needed)
  const tone = !s.counted_at ? 'uncounted' : free < 0 ? 'short' : s.low_at > 0 && free <= s.low_at ? 'low' : 'ok'
  // Enough for the open orders and back above the low mark.
  const buy = tone === 'short' || tone === 'low' ? round2(s.low_at - free + (s.low_at > 0 ? 1 : 0)) : 0
  return { needed, free, buy, tone }
}

/**
 * Can one more of `key` be made? NULL = stock cannot say: nothing that is
 * counted is linked to it, so the website keeps offering it.
 */
export function inStock(key: string, stock: readonly StockItem[], open: Record<string, number>): boolean | null {
  const linked = stock.filter(s => s.uses[key] && s.counted_at)
  return linked.length ? linked.every(s => stockState(s, open).free >= s.uses[key]) : null
}

/** "box:lilac" → "Lilac box". */
export function useLabel(key: string, boxes: readonly Colour[], ribbons: readonly Colour[]): string {
  const [kind, id] = key.split(':')
  if (id) return `${(kind === 'box' ? boxes : ribbons).find(c => c.id === id)?.name ?? id} ${kind}`
  return PACKING_KEYS[key] ?? KIT_ITEMS[key]?.name ?? key
}
export function useKeys(boxes: readonly Colour[], ribbons: readonly Colour[]): string[] {
  return [...boxes.map(b => `box:${b.id}`), ...ribbons.map(r => `ribbon:${r.id}`), ...Object.keys(PACKING_KEYS), ...Object.keys(KIT_ITEMS)]
}
