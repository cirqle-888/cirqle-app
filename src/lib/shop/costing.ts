/**
 * Hamper costing — what each Memoura hamper costs to make, per plan.
 *
 * Pure helpers shared by the Costs & Plans screen and its server actions.
 * Internal figures: nothing here is sent to the public website.
 *
 *   cost          = items × (1 + waste %) + making charge (+ courier, when delivery is free)
 *   lowest price  = cost ÷ 0.9, so at least 10% of the price is left
 */

import { round2 } from '@/lib/calculations/currency'

export const MIN_MARGIN = 0.1

export type PlanStatus = 'confirmed' | 'proposed'
export type PlanDelivery = 'extra' | 'free'

export interface CostPlan {
  key: string
  name: string
  price: number
  status: PlanStatus
  /** Making charge for one hamper. */
  labour: number
  /** 'extra' = the customer pays the courier; 'free' = we pay it out of the price. */
  delivery: PlanDelivery
  courier: number | null
}

export interface CostItem {
  name: string
  /** What one costs today. */
  now: number
  /** What we want to pay. NULL = no target, so today's cost is used. */
  target: number | null
  /** True until there is a real bill. */
  estimate: boolean
  /** How many each plan uses, by plan key. Missing = none. */
  qty: Record<string, number>
}

/** Something optional a customer can add to any plan, for its own extra price. */
export interface CostAddon {
  name: string
  cost: number
  price: number
  status: PlanStatus
  estimate: boolean
}

export interface Costing {
  id: string
  name: string
  note: string | null
  waste_pct: number
  plans: CostPlan[]
  items: CostItem[]
  addons: CostAddon[]
  sort: number
  updated_at: string | null
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const money = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? round2(Math.min(n, 9_999_999)) : 0
}
const moneyOrNull = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : money(v))
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) : []

export function cleanCosting(r: Record<string, unknown>): Costing {
  const used = new Set<string>()
  const plans: CostPlan[] = list(r.plans).slice(0, 8).flatMap(p => {
    const name = text(p.name, 40), key = text(p.key, 40)
    if (!name || !key || used.has(key)) return []
    used.add(key)
    return [{
      key, name, price: money(p.price),
      status: p.status === 'confirmed' ? 'confirmed' as const : 'proposed' as const,
      labour: money(p.labour),
      delivery: p.delivery === 'free' ? 'free' as const : 'extra' as const,
      courier: moneyOrNull(p.courier),
    }]
  })
  const items: CostItem[] = list(r.items).slice(0, 60).flatMap(i => {
    const name = text(i.name, 80)
    if (!name) return []
    const raw = (i.qty && typeof i.qty === 'object' ? i.qty : {}) as Record<string, unknown>
    const qty: Record<string, number> = {}
    for (const p of plans) {
      const n = Object.hasOwn(raw, p.key) ? money(raw[p.key]) : 0
      if (n > 0) qty[p.key] = n
    }
    return [{ name, now: money(i.now), target: moneyOrNull(i.target), estimate: i.estimate !== false, qty }]
  })
  const addons: CostAddon[] = list(r.addons).slice(0, 30).flatMap(a => {
    const name = text(a.name, 80)
    return name ? [{
      name, cost: money(a.cost), price: money(a.price),
      status: a.status === 'confirmed' ? 'confirmed' as const : 'proposed' as const,
      estimate: a.estimate !== false,
    }] : []
  })
  return {
    id: String(r.id ?? ''),
    name: text(r.name, 80),
    note: text(r.note, 500) || null,
    waste_pct: Math.min(100, money(r.waste_pct)),
    plans, items, addons,
    sort: Number(r.sort) || 0,
    updated_at: typeof r.updated_at === 'string' ? r.updated_at : null,
  }
}

export interface PlanCost {
  /** False when the plan has no items yet: every figure below is then meaningless. */
  known: boolean
  total: number
  /** Price minus cost. */
  left: number
  /** Share of the price that is left, 0–1. NULL without a price. */
  margin: number | null
  lowestPrice: number
  belowLowest: boolean
}

/** What one plan costs with today's prices ('now') or the prices we aim for ('target'). */
export function planCost(c: Pick<Costing, 'waste_pct' | 'items'>, plan: CostPlan, basis: 'now' | 'target' = 'now'): PlanCost {
  const used = c.items.filter(i => (i.qty[plan.key] ?? 0) > 0)
  const goods = used.reduce((s, i) => s + (basis === 'target' ? i.target ?? i.now : i.now) * i.qty[plan.key], 0)
  const courier = plan.delivery === 'free' ? plan.courier ?? 0 : 0
  const total = round2(goods * (1 + c.waste_pct / 100) + plan.labour + courier)
  const left = round2(plan.price - total)
  const lowestPrice = Math.ceil(round2(total / (1 - MIN_MARGIN)))
  return {
    known: used.length > 0,
    total, left,
    margin: plan.price > 0 ? left / plan.price : null,
    lowestPrice,
    belowLowest: used.length > 0 && plan.price < lowestPrice,
  }
}

/** What is left from one optional item, after waste. */
export function addonCost(c: Pick<Costing, 'waste_pct'>, a: CostAddon) {
  const total = round2(a.cost * (1 + c.waste_pct / 100))
  const lowestPrice = Math.ceil(round2(total / (1 - MIN_MARGIN)))
  return { total, left: round2(a.price - total), lowestPrice, belowLowest: a.price < lowestPrice }
}

/** "Jar × 6", "Sweets × ½", "Maxi dress". */
export function itemLabel(name: string, qty: number): string {
  if (qty === 1) return name
  return `${name} × ${qty === 0.5 ? '½' : qty}`
}

/** True when at least one item has a target different from today's cost. */
export function hasTarget(c: Pick<Costing, 'items'>): boolean {
  return c.items.some(i => i.target !== null && i.target !== i.now)
}
