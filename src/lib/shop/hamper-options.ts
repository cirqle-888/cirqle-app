/**
 * What the website's hamper page offers (pure, no I/O).
 *
 * The website has its own built-in list. The app keeps only what is different:
 * a colour switched off, a price changed, a new ribbon. Each choice is Auto
 * (follows the stock), On or Off, and the website is told the final answer,
 * never a stock count.
 */

import { round2 } from '@/lib/calculations/currency'
import { BOX_COLOURS, KITS, KIT_ITEMS, RIBBON_COLOURS, type Colour } from '@/lib/orders/kits'
import { inStock, type StockItem } from './stock'

export const OPTION_KINDS = ['box', 'ribbon', 'theme', 'item', 'plan', 'occasion'] as const
export type OptionKind = (typeof OPTION_KINDS)[number]
export type OptionMode = 'auto' | 'on' | 'off'

/** A saved change. `kit` is '' except for items, plans and picture themes. */
export interface OptionRow { kind: OptionKind; kit: string; ref: string; mode: OptionMode; name: string | null; hex: string | null; box: string | null; ribbon: string | null; prices: number[] | null }

export interface HamperOption {
  kind: OptionKind; kit: string; ref: string; name: string
  hex?: string; box?: string; ribbon?: string
  mode: OptionMode
  on: boolean
  /** What the stock says; NULL = not linked to counted stock. */
  stock: boolean | null
  /** Our price when it was changed here; NULL = the website's own. */
  prices: number[] | null
  /** How many prices it has. 0 = no price of its own here. */
  priceSlots: number
  sizes?: string[]
  /** Added in the app, not one of the website's own. */
  custom: boolean
}

const THEMES = [
  ['classic', 'Memoura classic', 'lilac', 'white'], ['blush', 'Soft blush', 'blush', 'white'], ['fresh', 'Fresh mint', 'mint', 'white'], ['baby', 'Baby blue', 'sky', 'white'],
  ['royal', 'Royal navy', 'navy', 'gold'], ['eid', 'Emerald and gold', 'emerald', 'gold'], ['ivory', 'Ivory and gold', 'ivory', 'gold'], ['rose', 'Deep rose', 'maroon', 'gold'],
] as const
/**
 * Picture themes drawn on the box (js/scenes.js on the website). Saved as
 * themes of the kit "scene": they have no colours of their own to follow.
 */
const SCENE_KIT = 'scene'
const SCENES = [
  ['balloons', 'Balloons'], ['hearts', 'Hearts'], ['beach', 'Beach'], ['rain', 'Monsoon'], ['hills', 'Hills'], ['backwater', 'Backwaters'], ['stars', 'Starry night'], ['city', 'City lights'],
  ['drive', 'Long drive'], ['school', 'School days'], ['blooms', 'Flowers'], ['clouds', 'Little clouds'], ['moon', 'Lanterns'], ['pookalam', 'Pookalam'], ['snow', 'Snowfall'], ['own', 'Your idea'],
] as const
const OCCASIONS = [['birthday', 'Birthday'], ['anniversary', 'Anniversary'], ['mom', 'Mom-to-be'], ['ramadan', 'Ramadan']] as const

const ID = /^[a-z0-9]{1,30}$/
const HEX = /^#[0-9a-f]{6}$/i
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
/** "Rose gold" → "rosegold". The website allows only letters and digits. */
export const optionId = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '').slice(0, 30)

export function cleanOption(r: Record<string, unknown>): OptionRow | null {
  const kind = OPTION_KINDS.find(k => k === r.kind), ref = str(r.ref, 30)
  if (!kind || !ID.test(ref)) return null
  const prices = Array.isArray(r.prices) ? r.prices.map(p => round2(Number(p))).slice(0, 5) : []
  const id = (v: unknown) => (ID.test(str(v, 30)) ? str(v, 30) : null)
  return {
    kind, ref, kit: str(r.kit, 30), mode: r.mode === 'on' || r.mode === 'off' ? r.mode : 'auto',
    name: str(r.name, 40) || null, hex: HEX.test(str(r.hex, 7)) ? str(r.hex, 7).toUpperCase() : null,
    box: id(r.box), ribbon: id(r.ribbon),
    prices: prices.length && prices.every(p => Number.isFinite(p) && p > 0) ? prices : null,
  }
}

/** Every choice the hamper page has, with what is saved and what the stock says. */
export function resolveOptions(rows: readonly OptionRow[], stock: readonly StockItem[], open: Record<string, number>): HamperOption[] {
  const out: HamperOption[] = []
  const seen = new Set<string>()
  const id = (kind: string, kit: string, ref: string) => `${kind}/${kit}/${ref}`
  const saved = new Map(rows.map(r => [id(r.kind, r.kit, r.ref), r]))
  const add = (kind: OptionKind, kit: string, ref: string, name: string, key: string | null, more: Partial<HamperOption> = {}) => {
    const k = id(kind, kit, ref), r = saved.get(k)
    seen.add(k)
    const has = key ? inStock(key, stock, open) : null
    const mode = r?.mode ?? 'auto'
    const slots = more.priceSlots ?? 0
    out.push({
      custom: false, ...more, kind, kit, ref, name, mode, stock: has,
      on: mode === 'auto' ? has !== false : mode === 'on',
      prices: r?.prices && r.prices.length === slots ? r.prices : null, priceSlots: slots,
    })
  }
  const colours = (kind: 'box' | 'ribbon', base: readonly Colour[]) => {
    for (const c of base) add(kind, '', c.id, c.name, `${kind}:${c.id}`, { hex: c.hex })
    for (const r of rows) if (r.kind === kind && r.name && r.hex && !seen.has(id(kind, '', r.ref))) add(kind, '', r.ref, r.name, `${kind}:${r.ref}`, { hex: r.hex, custom: true })
  }
  colours('box', BOX_COLOURS)
  colours('ribbon', RIBBON_COLOURS)
  for (const [ref, name, box, ribbon] of THEMES) add('theme', '', ref, name, null, { box, ribbon })
  for (const r of rows) if (r.kind === 'theme' && r.name && r.box && r.ribbon && !seen.has(id('theme', '', r.ref))) add('theme', '', r.ref, r.name, null, { box: r.box, ribbon: r.ribbon, custom: true })
  // A theme can only be offered while both its colours are.
  const colourOn = new Map(out.filter(o => o.kind === 'box' || o.kind === 'ribbon').map(o => [`${o.kind}:${o.ref}`, o.on]))
  for (const t of out) if (t.kind === 'theme') { t.stock = !!colourOn.get(`box:${t.box}`) && !!colourOn.get(`ribbon:${t.ribbon}`); t.on = t.stock && t.mode !== 'off' }
  for (const [ref, name] of SCENES) add('theme', SCENE_KIT, ref, name, null)
  for (const [ref, name] of OCCASIONS) add('occasion', '', ref, name, null)
  for (const k of KITS) {
    // Mini and Grand are shop gifts: their price and on/off are under Gifts.
    if (k.id !== 'photo') for (const p of k.plans) add('plan', k.id, p.id, p.name, null, { priceSlots: 1 })
    for (const i of k.items) if (!KIT_ITEMS[i].gift) add('item', k.id, i, KIT_ITEMS[i].name, i, { priceSlots: KIT_ITEMS[i].sizes?.length ?? 1, sizes: KIT_ITEMS[i].sizes })
  }
  return out
}

/** Box and ribbon colours by kind, for the order form and the stock form. */
export const coloursOf = (options: readonly HamperOption[], kind: 'box' | 'ribbon'): Colour[] =>
  options.filter(o => o.kind === kind).map(o => ({ id: o.ref, name: o.name, hex: o.hex ?? '#CCCCCC' }))

/**
 * The "hampers" part of the public feed: only what differs from the website's
 * own list. Public, so it says on or off and never why or how many.
 */
export function publicHampers(options: readonly HamperOption[]) {
  const of = (kind: OptionKind) => options.filter(o => o.kind === kind && (o.custom || !o.on || o.prices))
  const price = (o: HamperOption) => (!o.prices ? {} : o.priceSlots > 1 ? { prices: o.prices } : { price: o.prices[0] })
  const sites = (kit: string) => KITS.find(k => k.id === kit)?.sites ?? []
  const colour = (o: HamperOption) => ({ id: o.ref, name: o.name, hex: o.hex, on: o.on })
  return {
    boxes: of('box').map(colour),
    ribbons: of('ribbon').map(colour),
    themes: of('theme').filter(o => o.kit !== SCENE_KIT).map(o => ({ id: o.ref, name: o.name, box: o.box, ribbon: o.ribbon, on: o.on })),
    scenes: of('theme').filter(o => o.kit === SCENE_KIT).map(o => ({ id: o.ref, on: o.on })),
    items: of('item').flatMap(o => sites(o.kit).map(hamper => ({ hamper, id: o.ref, ...price(o), on: o.on }))),
    plans: of('plan').flatMap(o => sites(o.kit).map(hamper => ({ hamper, id: o.ref, ...price(o), on: o.on }))),
    occasions: of('occasion').map(o => ({ id: o.ref, on: o.on })),
  }
}
